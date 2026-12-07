// A GitHub connection's token in the key vault: one record of kind "github" per origin
// the connection needs (githubOrigins), each sending the token as a `Basic` value, and a
// marker `{ vaultRefs: { <origin>: <ref> } }` in repository-secrets/<id>.json instead of
// the token. An older release reads the marker as "no token".
//
// Saving a token puts every record, proves through the vault's list that it holds them
// with their kind and binding, and checks the token through them before the store writes
// the marker. When the vault cannot reach the host (`tls`, `unreachable`: a certificate
// or proxy only this server or git knows), the records go and the token stays a file
// with that reason. Rotation writes the new records, switches the marker, then removes
// the old records. In file mode, or while new GitHub tokens stay files
// (`fileReasonFor("github")`), every call is the store's as before.
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { basicToken, sameBinding } from "../ssh/vault-token-wire.js";
import { checkGithubToken, githubApiBase, tokenType } from "./github-token-check.js";
import { httpsOrigin, tokenValue } from "./repository-store.js";

export const GITHUB_KIND = "github";
export const GITHUB_PLACEMENT = Object.freeze({
  in: "header",
  name: "authorization",
  prefix: "Basic ",
});
// Vault failures that mean "the vault cannot reach this host", not "the token is bad".
const hostReasons = new Set(["tls", "unreachable"]);

/** The origins a connection to `host` needs a record for. */
export function githubOrigins(host) {
  const url = new URL(host);
  if (url.hostname === "github.com")
    return [
      "https://github.com",
      "https://api.github.com",
      "https://gist.github.com",
      "https://uploads.github.com",
    ];
  // GitHub Enterprise Cloud with data residency (githubApiBase).
  if (url.hostname.endsWith(".ghe.com") && url.hostname.split(".").length === 3)
    return [url.origin, `https://api.${url.host}`, `https://uploads.${url.host}`];
  // GitHub Enterprise Server: its API lives under the host; gists under gist.<host>.
  return [url.origin, `https://gist.${url.host}`];
}

/** The record secret of a token: base64 of `x-access-token:<token>`. */
export function basicSecret(token) {
  return Buffer.from(`x-access-token:${token}`).toString("base64");
}

/** The token of a record secret, or null. */
export function tokenOfBasic(secret) {
  return basicToken(secret);
}

export class GithubTokenVault {
  constructor({
    repositories,
    tokens = null,
    originFor = (origin) => origin,
    onSaved = () => {},
    log = console,
  }) {
    this.repositories = repositories;
    this.tokens = tokens;
    // Maps a logical origin to the origin stored in its record (identity in production).
    this.originFor = originFor;
    this.onSaved = onSaved;
    this.log = log;
  }
  get vaultMode() {
    return this.tokens?.mode === "vault";
  }

  async create(input = {}) {
    if (!this.vaultMode || this.tokens.fileReasonFor(GITHUB_KIND))
      return this.saved(this.repositories.createCredential(input));
    const host = httpsOrigin(input?.host);
    const token = tokenValue(input?.token);
    return this.withRecords(host, token, null, (options) =>
      this.repositories.createCredential(input, options),
    );
  }

  async update(id, input = {}) {
    const store = this.repositories;
    const item = store.credential(id);
    const token = tokenValue(input?.token, true);
    const host = input?.host === undefined ? item.host : httpsOrigin(input.host);
    const old = this.refs(id);
    if (!token) {
      // The records are bound to the old host's origins and the vault never returns
      // the token: a new host needs it again.
      if (old && host !== item.host)
        throw problem(serverMessages.repositories.accessTokenRequired);
      return store.updateCredential(id, input);
    }
    if (!this.vaultMode || this.tokens.fileReasonFor(GITHUB_KIND)) {
      const saved = this.saved(store.updateCredential(id, input));
      await this.dropUnnamed(id, old);
      return saved;
    }
    return this.withRecords(host, token, id, (options) =>
      store.updateCredential(id, input, options),
    ).finally(() => this.dropUnnamed(id, old));
  }

  async remove(id) {
    const old = this.refs(id);
    this.repositories.removeCredential(id);
    if (old) await this.drop(Object.values(old));
  }

  /** The connection's refs by origin, or null when its token is no marker. */
  refs(id) {
    return this.repositories.secret(id)?.vaultRefs ?? null;
  }

  /** `{ ref, fetchImpl }` for requests to `origin` with the connection's token, or null. */
  access(id, origin) {
    const ref = this.vaultMode ? this.refs(id)?.[origin] : null;
    return ref ? { ref, fetchImpl: this.fetchFor(ref, origin) } : null;
  }

  /** The credential as the API shows it: where its token lives, and why a file. */
  view(credential) {
    const secret = this.repositories.secret(credential.id);
    const inVault = Boolean(secret?.vaultRefs);
    const fileReason =
      this.vaultMode && secret?.token
        ? (credential.tokenFileReason ?? this.tokens.fileReasonFor(GITHUB_KIND) ?? null)
        : null;
    return {
      ...credential,
      tokenStorage: inVault ? "vault" : "file",
      tokenFileReason: fileReason,
    };
  }

  // Puts the records of `token` for `host`, proves and checks them, then lets `write`
  // save the marker (or the token, when the vault cannot reach the host). Records no
  // marker names after a failure are removed again.
  async withRecords(host, token, id, write) {
    const store = this.repositories;
    const refs = {};
    let fileReason = null;
    let check = null;
    try {
      if (await this.putAll(host, token, refs)) {
        const outcome = await this.check(host, token, refs);
        if (outcome.reason) {
          fileReason = `host-${outcome.reason}`;
          this.log.warn(
            `The GitHub token for ${new URL(host).hostname} stays a file: the key vault cannot reach the host (${outcome.reason}).`,
          );
        } else check = outcome.result;
      }
    } catch (error) {
      await this.drop(Object.values(refs));
      throw error;
    }
    const vaultRefs = check ? refs : null;
    if (!vaultRefs) await this.drop(Object.values(refs));
    let saved;
    try {
      saved = write({ vaultRefs, fileReason });
    } catch (error) {
      if (vaultRefs) await this.dropUnnamed(id, vaultRefs);
      throw error;
    }
    if (check) {
      const item = store.credential(saved.id);
      item.tokenCheck = check;
      store.save();
      saved = { ...saved, tokenCheck: check };
    }
    return this.saved(saved);
  }

  // Fills `refs` with one record per origin; false when the vault leaves the token a
  // file (outside its limits) or does not hold what it was given.
  async putAll(host, token, refs) {
    const secret = basicSecret(token);
    for (const origin of githubOrigins(host)) {
      const ref = await this.tokens.put(
        {
          kind: GITHUB_KIND,
          origin: this.originFor(origin),
          placement: GITHUB_PLACEMENT,
        },
        secret,
      );
      if (!ref) return false;
      refs[origin] = ref;
    }
    const listed = new Map((await this.tokens.list()).map((r) => [r.ref, r]));
    return Object.entries(refs).every(([origin, ref]) => {
      const record = listed.get(ref);
      return (
        record?.kind === GITHUB_KIND &&
        sameBinding(record, {
          origin: this.originFor(origin),
          placement: GITHUB_PLACEMENT,
        })
      );
    });
  }

  // The token check through the API origin's record; `reason` names a vault failure
  // that means the vault cannot reach the host.
  async check(host, token, refs) {
    const api = new URL(githubApiBase(host)).origin;
    const fetchImpl = this.fetchFor(refs[api], api);
    let reason = null;
    const result = await checkGithubToken({
      host,
      knownType: tokenType(token),
      signal: this.repositories.checks?.signal,
      fetchImpl: async (...args) => {
        try {
          return await fetchImpl(...args);
        } catch (error) {
          if (error?.code === "VAULT_FORWARD_FAILED" && hostReasons.has(error.reason))
            reason ??= error.reason;
          throw error;
        }
      },
    });
    return { result, reason };
  }

  // The vault's fetch for `ref`, sending requests for the logical `origin` to the
  // origin its record is bound to.
  fetchFor(ref, origin) {
    const { fetchImpl } = this.tokens.access(ref);
    const target = this.originFor(origin);
    if (target === origin) return fetchImpl;
    return (input, init) => {
      const url = new URL(input?.url ?? String(input));
      return fetchImpl(`${target}${url.pathname}${url.search}`, init);
    };
  }

  saved(credential) {
    this.onSaved(credential.id);
    return credential;
  }

  // Removes the refs of `candidates` the connection's marker does not name (all of
  // them for a connection that was never saved).
  async dropUnnamed(id, candidates) {
    if (!candidates) return;
    const named = new Set(Object.values((id && this.refs(id)) || {}));
    await this.drop(Object.values(candidates).filter((ref) => !named.has(ref)));
  }

  // Best effort: a record left behind goes with the start's reconciliation.
  async drop(refs) {
    for (const ref of refs) await this.tokens.remove(ref).catch(() => {});
  }
}
