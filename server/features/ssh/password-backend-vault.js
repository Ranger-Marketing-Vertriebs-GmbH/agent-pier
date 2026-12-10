// The vault password backend: SFTP passwords live in the vault daemon, which signs in to
// the target itself through its SFTP relay (vault/relay.mjs). This side hands a password
// to the vault once and never gets it back, so there is no `read`.
//
// Without a relay (a protocol-1 vault, no relay host key, or a relay socket other than
// the one derived from the agent socket) new passwords are written as files, as in file
// mode; a password already in the vault never falls back to a file.
import fs from "node:fs";
import { vaultAccessDenied, vaultUnreachable } from "./ssh-errors.js";
import { accessForSocket } from "./vault-access.js";
import { ACCESS_PROTOCOL, relayAccessLine } from "./vault-access-wire.js";
import { VaultClient } from "./vault-client.js";
import { relaySocketFor } from "./vault-relay-wire.js";

/** The options of a removal; asking for one revision and keeping one is refused. */
function removeOptions(options = {}) {
  if (options.revision !== undefined && options.keepRevision !== undefined)
    throw new TypeError("Remove one revision or keep one, not both");
  return options;
}

/**
 * Removes the password files of one access: one revision, all but `keepRevision`, or
 * all of them. Asking for both is a programming error.
 */
export function removePasswordFiles(passwords, accessId, options = {}) {
  const { revision, keepRevision } = removeOptions(options);
  if (revision !== undefined)
    fs.rmSync(passwords.file(accessId, revision), { force: true });
  else if (keepRevision !== undefined) passwords.removeOthers(accessId, keepRevision);
  else passwords.removeHost(accessId);
}

/** Whether the password file of an access revision exists; false for a bad id. */
export function hasPasswordFile(passwords, accessId, revision) {
  try {
    return fs.existsSync(passwords.file(accessId, revision));
  } catch {
    return false;
  }
}

// A refusal, also of the access key, is an answer: the vault runs.
const answered = (error) =>
  error?.code === "SSH_VAULT_REFUSED" || error?.code === "SSH_VAULT_ACCESS_DENIED";

const sameRelay = (a, b) => a?.socket === b?.socket && a?.hostKey === b?.hostKey;

// The relay the vault names, when it is the one this instance's agent socket implies.
function relayOf(info, agentSocket) {
  if (!(info.version >= 2) || !info.relayHostKey || !info.relaySocket) return null;
  const expected = relaySocketFor(agentSocket);
  if (!expected || info.relaySocket !== expected) return null;
  return { socket: info.relaySocket, hostKey: info.relayHostKey };
}

// `backend.onReachability(reachable)`, when set, hears every vault operation's outcome
// as key-backend-vault.js reports it: false when the vault did not answer, true when it
// did (also with a refusal). `backend.onRelayChange(relay)`, when set, hears a probe
// that saw another relay than the last one (it appeared, went, or changed socket or
// host key); a probe the vault did not answer changes nothing.
const ACCESS_CHECK_MS = 2000;

export function createVaultPasswordBackend({ socket, passwords }) {
  const access = accessForSocket(socket);
  const client = new VaultClient({ socket, access });
  // One short keyed request for checkAccess, never the long default wait.
  const checker = new VaultClient({ socket, access, timeoutMs: ACCESS_CHECK_MS });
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
  // Asks the vault and keeps what it says about the relay.
  async function probe() {
    const info = await ask(() => (access ? access.refresh() : client.versionInfo()));
    const relay = relayOf(info, socket);
    const changed = !sameRelay(relay, backend.relay);
    backend.relay = relay;
    if (changed)
      try {
        backend.onRelayChange?.(relay);
      } catch {
        // A listener never fails a probe.
      }
    return { version: info.version, relay: backend.relay, passwords: info.passwords };
  }
  const backend = {
    mode: "vault",
    relay: null,
    onReachability: null,
    onRelayChange: null,
    probe,
    // A vault with a relay stores the password; otherwise it becomes a file.
    async put(binding, password) {
      const { relay } = await probe();
      if (!relay) {
        passwords.write(binding.accessId, binding.revision, password);
        return "file";
      }
      await ask(() => client.putPassword(binding, password));
      return "vault";
    },
    // The vault first, the files last: a vault that does not answer or refuses leaves
    // every file in place, so a failed removal never loses a password still in use.
    async remove(accessId, options = {}) {
      removeOptions(options);
      const { relay } = await probe();
      if (relay) await ask(() => client.removePasswords(accessId, options));
      removePasswordFiles(passwords, accessId, options);
    },
    // The revisions and bindings the vault holds for an access (never a password);
    // none without a relay. The move proves a put with it (vault-password-move.js).
    async list(accessId) {
      const { relay } = await probe();
      if (!relay) return [];
      return ask(() => client.listPasswords(accessId));
    },
    // Only asked when no file answers (see `has` below).
    async hasInVault(accessId, revision) {
      const { relay } = await probe();
      if (!relay) return false;
      const records = await ask(() => client.listPasswords(accessId));
      return records.some((record) => record.revision === revision);
    },
    // The relay's first line for `login` (vault-access-wire.js) once the vault requires
    // the access key, as the last probe saw it; null before.
    relayPreamble(login) {
      const key = access?.key() ?? null;
      return key ? relayAccessLine(login, key) : null;
    },
    // Whether the vault, as last seen, refuses this installation's access key: a relay
    // that then drops a connection unanswered refused the key, it is not busy.
    refusesAccess() {
      return Boolean(access?.standing()) && access.protocol >= ACCESS_PROTOCOL;
    },
    // One keyed request to a vault that requires the key, so `refusesAccess()` says
    // what the vault answers now (a denial marks the access refused, a success clears
    // it). Rejects when the vault does not answer or refuses.
    async checkAccess() {
      if (!access || (access.protocol !== null && access.protocol < ACCESS_PROTOCOL))
        return;
      await checker.identities();
    },
    // A password whose file exists is a file (not moved yet); any other is in the vault.
    location(accessId, revision) {
      return hasPasswordFile(passwords, accessId, revision) ? "file" : "vault";
    },
    settle(accessId) {
      passwords.settle(accessId);
    },
  };
  // Reachability is reported only by operations that asked the vault.
  for (const name of ["probe", "put", "remove", "list", "hasInVault"]) {
    const operation = backend[name];
    backend[name] = async (...args) => {
      try {
        const result = await operation(...args);
        backend.onReachability?.(true);
        return result;
      } catch (error) {
        if (error?.code === "SSH_VAULT_UNREACHABLE") backend.onReachability?.(false);
        else if (answered(error)) backend.onReachability?.(true);
        throw error;
      }
    };
  }
  const { hasInVault } = backend;
  delete backend.hasInVault;
  // A file answers without the vault, so it reports no reachability.
  backend.has = async (accessId, revision) =>
    hasPasswordFile(passwords, accessId, revision) || hasInVault(accessId, revision);
  return backend;
}
