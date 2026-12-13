// The vault token backend: HTTP tokens live in the vault daemon, which holds each as a
// record bound to an origin and a placement and inserts it into requests sent through
// its forwarder socket (vault/forwarder.mjs). This side hands a token to the vault once
// and never gets it back; it uses one through `access(ref).fetchImpl`, or opens a
// WebSocket with it through `access(ref).connect`.
//
// New tokens stay with their stores as plaintext while the vault cannot take them (an
// older protocol, no forwarder) or while this server has its own network settings
// (a proxy or its own CA, which the vault would not use); a token already in the vault
// never falls back to a file, and is used through the vault in every case.
import { randomUUID } from "node:crypto";
import { proxyRouted } from "../../lib/proxy-environment.js";
import { withoutSessionToolsCa } from "../../lib/clean-environment.js";
import { vaultAccessDenied, vaultUnreachable } from "./ssh-errors.js";
import { accessForSocket } from "./vault-access.js";
import { VaultClient } from "./vault-client.js";
import { createVaultFetch } from "./vault-fetch.js";
import { VaultTokenClient } from "./vault-token-client.js";
import { createVaultWebSocket } from "./vault-websocket.js";
import {
  MCP_HEADER_KIND,
  MODEL_KEY_KIND,
  OAUTH_KIND,
  SERVICE_KEY_KINDS,
  checkedRef,
  forwarderSocketFor,
  oauthBinding,
  oauthListed,
  oauthTokens,
  tokenBinding,
  validSecret,
} from "./vault-token-wire.js";

/** The vault protocol that brings the forwarder and token records. */
const TOKEN_PROTOCOL = 3;
/**
 * Kinds that need a later protocol: a protocol 3 vault would cut a git pack short, a
 * protocol 4 vault a model call that thinks for minutes, a protocol 5 vault would hold
 * the service kinds to the shared budget and pass no WebSocket, a protocol 6 vault knows
 * no MCP header records and takes one ref per forward only, a protocol 7 vault no OAuth
 * logins.
 */
const kindProtocol = {
  github: 4,
  [MODEL_KEY_KIND]: 5,
  ...Object.fromEntries(SERVICE_KEY_KINDS.map((kind) => [kind, 6])),
  [MCP_HEADER_KIND]: 7,
  [OAUTH_KIND]: 8,
};
const caVariables = ["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR"];

/**
 * Whether this server routes through a proxy or trusts its own CA. The trust an outer
 * session tools door gave a session this server runs in is not its own.
 */
export function ownNetworkSettings(input = process.env) {
  const env = withoutSessionToolsCa(input);
  return (
    proxyRouted(env) ||
    caVariables.some((name) => typeof env?.[name] === "string" && env[name] !== "")
  );
}

// A refusal, also of the access key, is an answer: the vault runs.
const answered = (error) =>
  error?.code === "SSH_VAULT_REFUSED" || error?.code === "SSH_VAULT_ACCESS_DENIED";

// The file reasons under which the vault serves this instance no forwarder.
const unservedReasons = new Set(["update-needed", "no-forwarder"]);

// Why new tokens of `kind` stay files, as one version reply says; null when the vault
// takes them.
function fileReasonOf(info, forwarder, env, kind) {
  const needed = Object.hasOwn(kindProtocol, kind) ? kindProtocol[kind] : TOKEN_PROTOCOL;
  if (!(info.version >= needed)) return "update-needed";
  if (!forwarder || info.forwarderSocket !== forwarder) return "no-forwarder";
  if (ownNetworkSettings(env)) return "proxy-or-ca";
  return null;
}

// `backend.onReachability(reachable)` hears every vault operation's outcome as
// password-backend-vault.js reports it, and every vaultFetch's. `backend.onChange()`
// hears an operation after which the held refs or the file reason differ.
export function createVaultTokenBackend({ socket, env = process.env }) {
  const forwarder = forwarderSocketFor(socket);
  const vaultAccess = accessForSocket(socket);
  const vault = new VaultClient({ socket, access: vaultAccess });
  const tokens = forwarder ? new VaultTokenClient({ socket: forwarder }) : null;
  // ref → { ref, kind, origin, placement }; null until the vault listed them.
  let held = null;
  // The file reasons of the kinds in kindProtocol, as the last version reply said.
  let kindReasons = {};

  // One vault call; a vault that does not answer becomes the API problem (503).
  async function ask(call) {
    try {
      return await call();
    } catch (error) {
      if (error?.code === "SSH_VAULT_UNREACHABLE") throw vaultUnreachable();
      if (error?.code === "SSH_VAULT_ACCESS_DENIED") throw vaultAccessDenied();
      throw error;
    }
  }
  // Asks for the version; when the vault serves the derived forwarder, renews the held
  // refs from its list. The file reason follows the reply.
  async function refreshState() {
    const info = await ask(() =>
      vaultAccess ? vaultAccess.refresh() : vault.versionInfo(),
    );
    const served =
      info.version >= TOKEN_PROTOCOL &&
      Boolean(forwarder) &&
      info.forwarderSocket === forwarder;
    let entries = [];
    if (served) {
      entries = await ask(() => tokens.list());
      held = new Map(entries.map((entry) => [entry.ref, entry]));
    }
    backend.fileReason = fileReasonOf(info, forwarder, env);
    kindReasons = Object.fromEntries(
      Object.keys(kindProtocol).map((kind) => [
        kind,
        fileReasonOf(info, forwarder, env, kind),
      ]),
    );
    return { info, served, entries };
  }
  async function probe() {
    const { info, served } = await refreshState();
    return {
      version: info.version,
      forwarder: served ? forwarder : null,
      tokens: info.tokens,
    };
  }

  const backend = {
    mode: "vault",
    fileReason: null,
    onReachability: null,
    onChange: null,
    probe,
    // fileReason for tokens of `kind`, as the last probe saw it.
    fileReasonFor(kind) {
      return Object.hasOwn(kindReasons, kind) ? kindReasons[kind] : backend.fileReason;
    },
    // The new ref, or null when the token stays with its store as plaintext.
    async put({ kind, origin, placement }, secret) {
      await refreshState();
      if (backend.fileReasonFor(kind)) return null;
      const binding = tokenBinding({ origin, placement });
      if (!binding || !validSecret(binding.placement, secret, kind)) return null;
      const ref = randomUUID();
      await ask(() => tokens.put({ ref, kind, ...binding, secret }));
      held.set(ref, { ref, kind, ...binding });
      return ref;
    },
    // An OAuth login: the new ref, or null when it stays with its store (a vault before
    // protocol 8, no forwarder, own network settings, or a binding or tokens the wire
    // rules refuse). The tokens go to the vault once; the record is listed without them.
    async putLogin(binding, { access, refresh, expiresAt }) {
      await refreshState();
      if (backend.fileReasonFor(OAUTH_KIND)) return null;
      const login = oauthBinding(binding);
      const tokenPair = oauthTokens({ access, refresh, expiresAt });
      if (!login || !tokenPair) return null;
      const ref = randomUUID();
      await ask(() => tokens.putLogin({ ref, ...login, ...tokenPair }));
      held.set(
        ref,
        oauthListed({ ref, ...login, expiresAt, generation: 1, state: "ok" }),
      );
      return ref;
    },
    // Nothing to remove while no forwarder is served: the vault holds no usable record.
    async remove(ref) {
      checkedRef(ref);
      const { served } = await refreshState();
      if (!served) return;
      await ask(() => tokens.remove(ref));
      held?.delete(ref);
    },
    // The vault's records; [] while no forwarder is served, the held refs left as they were.
    async list() {
      const { entries } = await refreshState();
      return entries;
    },
    holds(ref) {
      return held === null ? null : held.has(ref);
    },
    // The record as the vault last listed it, or null.
    record(ref) {
      return held?.get(ref) ?? null;
    },
    access(ref) {
      checkedRef(ref);
      if (!forwarder) throw new TypeError("The vault serves no forwarder");
      const origin = () => held?.get(ref)?.origin ?? null;
      return {
        ref,
        connect: createVaultWebSocket({ socket: forwarder, ref, origin }),
        fetchImpl: createVaultFetch({
          socket: forwarder,
          ref,
          origin,
          // While the vault is too old or serves no forwarder, a failed request is
          // that set-up problem, which the status names, not an outage.
          onReachability: (reachable) => {
            if (!reachable && unservedReasons.has(backend.fileReason)) return;
            backend.onReachability?.(reachable);
          },
        }),
      };
    },
  };

  const state = () =>
    `${backend.fileReason},${Object.values(kindReasons).join(",")}|${
      held === null
        ? "-"
        : [...held.values()]
            .map((entry) => (entry.state ? `${entry.ref}:${entry.state}` : entry.ref))
            .sort()
            .join(",")
    }`;
  // The operations run one at a time: a list answered after a later put or remove would
  // otherwise overwrite what that put or remove did to the held refs. Reachability is
  // reported only by operations that asked the vault; a change of the held refs or the
  // file reason is announced once the operation has ended.
  let queue = Promise.resolve();
  for (const name of ["probe", "put", "putLogin", "remove", "list"]) {
    const operation = backend[name];
    const run = async (args) => {
      const before = state();
      try {
        const result = await operation(...args);
        backend.onReachability?.(true);
        return result;
      } catch (error) {
        if (error?.code === "SSH_VAULT_UNREACHABLE") backend.onReachability?.(false);
        else if (answered(error)) backend.onReachability?.(true);
        throw error;
      } finally {
        if (state() !== before)
          try {
            backend.onChange?.();
          } catch {
            // A listener never fails an operation.
          }
      }
    };
    backend[name] = (...args) => {
      const result = queue.then(() => run(args));
      queue = result.catch(() => {});
      return result;
    };
  }
  return backend;
}
