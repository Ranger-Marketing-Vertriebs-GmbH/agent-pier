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
import fs from "node:fs";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem, readJSON } from "../../lib/storage.js";
import { brokerServes } from "../github-broker/broker-host.js";
import { basicToken, sameBinding, validRef } from "../ssh/vault-token-wire.js";
import { checkGithubToken, githubApiBase, tokenType } from "./github-token-check.js";
import { tokenValue } from "./repository-store.js";

export const GITHUB_KIND = "github";
export const GITHUB_PLACEMENT = Object.freeze({
  in: "header",
  name: "authorization",
  prefix: "Basic ",
});
// Vault failures that mean "the vault cannot reach this host", not "the token is bad".
const hostReasons = new Set(["tls", "unreachable"]);
// The start's move: how long its check through the records may take, and how many
// connections move at once.
const MOVE_CHECK_TIMEOUT_MS = 3000;
const MOVE_CONCURRENCY = 4;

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

const vaultFailure = (error) =>
  error?.code === "SSH_VAULT_UNREACHABLE"
    ? "the key vault is not reachable"
    : `the key vault could not be asked (${error?.code || "error"})`;

// The valid refs a secret file's marker names.
function markerRefs(saved) {
  const refs = saved?.vaultRefs;
  if (!refs || typeof refs !== "object" || Array.isArray(refs)) return [];
  return Object.values(refs).filter(validRef);
}

// The token of an exported record's secret, when it is one the store would save.
function exportedToken(secret) {
  const token = tokenOfBasic(secret);
  try {
    return token && tokenValue(token) === token ? token : null;
  } catch {
    return null;
  }
}

export class GithubTokenVault {
  constructor({
    repositories,
    tokens = null,
    originFor = (origin) => origin,
    onSaved = () => {},
    log = console,
    moveTimeoutMs = MOVE_CHECK_TIMEOUT_MS,
  }) {
    this.repositories = repositories;
    this.tokens = tokens;
    // Maps a logical origin to the origin stored in its record (identity in production).
    this.originFor = originFor;
    this.onSaved = onSaved;
    this.log = log;
    this.moveTimeoutMs = moveTimeoutMs;
  }
  get vaultMode() {
    return this.tokens?.mode === "vault";
  }

  // New GitHub tokens go into the vault: vault mode, and the vault takes the kind.
  get takesTokens() {
    return this.vaultMode && !this.tokens.fileReasonFor(GITHUB_KIND);
  }

  async create(input = {}) {
    const store = this.repositories;
    if (!this.vaultMode) return this.saved(store.createCredential(input));
    // Refused input costs no record and no request to GitHub.
    const { host, token } = store.credentialInput(input);
    if (!this.takesTokens) return this.saved(store.createCredential(input));
    return this.saved(
      await this.withRecords(host, token, null, (options) =>
        store.createCredential(input, options),
      ),
    );
  }

  async update(id, input = {}) {
    const store = this.repositories;
    if (!this.vaultMode) {
      const saved = store.updateCredential(id, input);
      return tokenValue(input?.token, true) ? this.saved(saved) : saved;
    }
    const { item, host, token } = store.credentialInput(input, id);
    const old = this.refs(id);
    if (!token) {
      // The records are bound to the old host's origins and the vault never returns
      // the token: a new host needs it again.
      if (old && host !== item.host)
        throw problem(serverMessages.repositories.accessTokenRequired);
      return store.updateCredential(id, input);
    }
    if (!this.takesTokens) {
      const saved = this.saved(store.updateCredential(id, input));
      await this.dropUnnamed(id, old);
      return saved;
    }
    return this.withRecords(host, token, id, (options) =>
      store.updateCredential(id, input, options),
    )
      .then((saved) => this.saved(saved))
      .finally(() => this.dropUnnamed(id, old));
  }

  async remove(id) {
    const old = this.refs(id);
    this.repositories.removeCredential(id);
    if (old) await this.drop(Object.values(old));
  }

  /**
   * Moves every token the store still holds as plaintext into the vault, each connection
   * as a save does (its own records, proof, check, marker), up to 4 at once (a host the
   * broker does not serve is skipped: its token stays a file as it is); a host the
   * vault cannot reach, or whose check takes longer than 3 s, keeps its token a file
   * with that reason, and is tried again at the next start. A secret file that cannot be
   * read stays. Nothing is tried while new GitHub tokens stay files, and nothing more
   * once the vault does not answer. A crash before a marker leaves records no marker
   * names (the reconciliation removes them). Vault mode only; never throws. Resolves
   * with `{ moved, left }`; one log line, without a token, names the tokens left.
   */
  async moveAll() {
    const result = { moved: 0, left: 0 };
    if (!this.vaultMode) return result;
    const store = this.repositories;
    const entries = [];
    for (const item of store.credentials) {
      // A host the broker does not serve stays a file without a write or a log line; one
      // that is served (again) moves.
      if (!brokerServes(item.host)) continue;
      try {
        const token = store.token(item.id);
        if (token) entries.push({ id: item.id, host: item.host, token });
      } catch {
        // A secret file that cannot be read stays as it is.
        result.left += 1;
      }
    }
    let reason = null;
    if (entries.length)
      try {
        await this.tokens.probe();
        const kindReason = this.tokens.fileReasonFor(GITHUB_KIND);
        if (kindReason)
          reason = `the key vault takes no new GitHub tokens (${kindReason})`;
      } catch (error) {
        reason = vaultFailure(error);
      }
    // Up to MOVE_CONCURRENCY connections at once, each with its own records; a vault
    // that stops answering ends the run and the rest stay files.
    let next = 0;
    const work = async () => {
      while (next < entries.length && !reason) {
        const entry = entries[next++];
        try {
          await this.withRecords(
            entry.host,
            entry.token,
            entry.id,
            (options) => this.commitMove(entry, options),
            { timeoutMs: this.moveTimeoutMs },
          );
          if (this.refs(entry.id)) result.moved += 1;
          else result.left += 1;
        } catch (error) {
          result.left += 1;
          if (error?.code === "SSH_VAULT_UNREACHABLE") reason ??= vaultFailure(error);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(MOVE_CONCURRENCY, entries.length) }, work),
    );
    result.left += entries.length - next;
    if (result.left) {
      const left = `${result.left} GitHub ${result.left === 1 ? "token stays" : "tokens stay"} plaintext`;
      this.log.warn(
        reason
          ? `${left}: ${reason}.`
          : `${left} (refused by the key vault, its host not served by the GitHub broker or not reachable through the vault, or its file unreadable).`,
      );
    }
    return result;
  }

  // The move's write: the marker, or the token again with the reason it stays a file;
  // only while the store still holds exactly the token the records carry.
  commitMove({ id, token }, { vaultRefs, fileReason }) {
    const store = this.repositories;
    const item = store.credentials.find((entry) => entry.id === id);
    if (!item || store.token(id) !== token)
      throw Object.assign(new Error("The GitHub token changed during the move"), {
        code: "GITHUB_TOKEN_CHANGED",
      });
    store.writeSecret(item, token, { vaultRefs, fileReason });
    store.save();
    return { ...item };
  }

  /**
   * The adapter of the start's reconciliation, status counts and take-in
   * (token-backend.js), with the refs grouped per connection. `commit` is never used:
   * the move is `moveAll`. `takeIn` writes the token of a marker's record back as
   * `{ token }` and then answers true for every other ref of that marker carrying the
   * same token, for the rest of this adapter's life. A record no marker names whose
   * token a connection to its origin holds as plaintext already (a take-in that ended
   * midway) is taken in as well, so its export file goes.
   */
  tokenStore() {
    const store = this.repositories;
    const taken = new Map();
    // A store that cannot be read throws, so no record is taken for unused.
    const groups = () => {
      readJSON(store.file, {});
      const found = [];
      for (const name of fs.readdirSync(store.secretDir)) {
        if (!name.endsWith(".json")) continue;
        const refs = markerRefs(readJSON(path.join(store.secretDir, name), null));
        if (refs.length) found.push(refs);
      }
      return found;
    };
    return {
      kind: GITHUB_KIND,
      markers: () => groups().flat(),
      markerGroups: groups,
      // One entry per connection, so the counts count connections.
      // A secret file that cannot be read is skipped, and so is a connection to a host the
      // broker does not serve: no start moves it, and the GitHub page names its reason.
      plaintext: () =>
        store.credentials.flatMap((item) => {
          if (!brokerServes(item.host)) return [];
          let token = null;
          try {
            token = store.token(item.id);
          } catch {}
          if (!token) return [];
          const secret = basicSecret(token);
          return [
            { id: item.id, origin: item.host, placement: GITHUB_PLACEMENT, secret },
          ];
        }),
      commit: () => false,
      settle: () => {},
      takeIn: (ref, secret, record) => {
        const token = exportedToken(secret);
        if (!token) return false;
        if (taken.has(ref)) return taken.get(ref) === token;
        const holdsAlready = (entry) => {
          try {
            return (
              store.token(entry.id) === token &&
              githubOrigins(entry.host).some((o) => this.originFor(o) === record?.origin)
            );
          } catch {
            return false;
          }
        };
        // A secret file that cannot be read names no ref here.
        const refsOf = (id) => {
          try {
            return Object.values(this.refs(id) ?? {});
          } catch {
            return [];
          }
        };
        const item = store.credentials.find((entry) => refsOf(entry.id).includes(ref));
        if (!item) return store.credentials.some(holdsAlready);
        const refs = refsOf(item.id);
        store.writeSecret(item, token);
        store.save();
        for (const each of refs) taken.set(each, token);
        return true;
      },
    };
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
    // A ref the vault does not hold (restored onto another vault, removed behind the
    // server's back, or file mode with a marker left): the token must be entered again.
    // `holds` answers from the refs the vault last listed, without asking it.
    const missing = markerRefs(secret).some((ref) => this.tokens?.holds(ref) === false);
    const inVault = Boolean(secret?.vaultRefs);
    const fileReason =
      this.vaultMode && secret?.token
        ? (credential.tokenFileReason ??
          (brokerServes(credential.host) ? null : "host-unsupported") ??
          this.tokens.fileReasonFor(GITHUB_KIND) ??
          null)
        : null;
    return {
      ...credential,
      tokenStorage: missing ? "missing" : inVault ? "vault" : "file",
      tokenFileReason: fileReason,
    };
  }

  // Puts the records of `token` for `host`, proves and checks them, then lets `write`
  // save the marker, or the token with the reason it stays a file: a host no door of
  // the broker serves (`host-unsupported`), a token the vault refuses (`outside-limits`,
  // unless the vault takes no GitHub tokens at all, which `view` names), or a host the
  // vault cannot reach. Records no marker names after a failure are removed again.
  async withRecords(host, token, id, write, { timeoutMs } = {}) {
    const store = this.repositories;
    const refs = {};
    let fileReason = null;
    let check = null;
    try {
      const put = brokerServes(host) ? await this.putAll(host, token, refs) : null;
      if (!put) fileReason = "host-unsupported";
      else if (put === "held") {
        const outcome = await this.check(host, token, refs, timeoutMs);
        if (outcome.reason) {
          fileReason = `host-${outcome.reason}`;
          this.log.warn(
            `The GitHub token for ${new URL(host).hostname} stays a file: the key vault cannot reach the host (${outcome.reason}).`,
          );
        } else check = outcome.result;
      } else if (put === "refused" && !this.tokens.fileReasonFor(GITHUB_KIND))
        fileReason = "outside-limits";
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
    return saved;
  }

  // Fills `refs` with one record per origin: "held" when the vault's list proves every
  // record, "refused" when the vault leaves the token a file (outside its limits, or
  // while it takes no GitHub tokens), "unproven" when its list lacks a record or shows
  // another binding.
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
      if (!ref) return "refused";
      refs[origin] = ref;
    }
    const listed = new Map((await this.tokens.list()).map((r) => [r.ref, r]));
    const held = Object.entries(refs).every(([origin, ref]) => {
      const record = listed.get(ref);
      return (
        record?.kind === GITHUB_KIND &&
        sameBinding(record, {
          origin: this.originFor(origin),
          placement: GITHUB_PLACEMENT,
        })
      );
    });
    return held ? "held" : "unproven";
  }

  // The token check through the API origin's record; `reason` names a vault failure
  // that means the vault cannot reach the host.
  // With `timeoutMs` (the move), a check that runs out of time counts as `unreachable`.
  async check(host, token, refs, timeoutMs) {
    const api = new URL(githubApiBase(host)).origin;
    const fetchImpl = this.fetchFor(refs[api], api);
    let reason = null;
    const timeout = timeoutMs ? AbortSignal.timeout(timeoutMs) : null;
    const stopping = this.repositories.checks?.signal;
    const signals = [stopping, timeout].filter(Boolean);
    const result = await checkGithubToken({
      host,
      knownType: tokenType(token),
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0],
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
    if (timeout?.aborted && !stopping?.aborted) reason ??= "unreachable";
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
