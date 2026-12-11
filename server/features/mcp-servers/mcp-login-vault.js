// The OAuth logins of central MCP servers and the key vault: right after a login
// completes, or after the server renewed one, its tokens become a vault record of kind
// oauth (put, then proven by one vault list) and the login file
// (mcp-oauth-agentpier.js, McpOAuthVault) keeps a marker instead (`store.seal`, only
// while the tokens are still the ones put). The vault renews such a login from then on;
// the server never does. A login stays a file with a reason while the vault takes no
// records of the kind, without a forwarder socket, when it does not fit the vault's
// rules (mcp-login-rules.js), or when the put fails ("vault-unreachable", "vault-full",
// "vault-refused"): a failed or unproven put leaves no record behind. A marker never
// falls back to a file: without a serving vault it reads as missing, never as logged
// out. A logout, a removal or a changed URL deletes the record; a new login replaces
// it. No seal lands while the server renews the login (the login stays a file, to move
// after the renewal). A ref a file login still names beside its tokens (an older
// AgentPier's) is stale: it goes once the login is sealed anew, else at the start's
// reconciliation, as no marker names it.
// No log line, error or status carries a token.
import fs from "node:fs";
import {
  OAUTH_KIND,
  OAUTH_PLACEMENT,
  oauthRecord,
  sameOAuthBinding,
  validRef,
} from "../ssh/vault-token-wire.js";
import { limitRefusal } from "./mcp-header-move.js";
import {
  expiryField,
  loginBinding,
  loginFileReason,
  loginOrigin,
  loginRef,
  loginTokens,
  staleLoginRef,
} from "./mcp-login-rules.js";

/** How long one vault list answers the status of every marker. */
const LIST_MS = 5000;
// The file reasons under which the vault serves no oauth record here.
const unservedReasons = new Set(["update-needed", "no-forwarder"]);

// What the adapter's markers answer while the login file does not exist: unknown, not
// none, so the reconciliation keeps the oauth records (a partial restore may bring the
// file back), as for the other token stores (vault-token-wiring.js).
const absent = () =>
  Object.assign(new Error("The MCP login file does not exist"), {
    code: "TOKEN_STORE_ABSENT",
  });

// Why a put failed, for the owner.
const putReason = (error) =>
  error?.code === "SSH_VAULT_UNREACHABLE"
    ? "vault-unreachable"
    : limitRefusal(error)
      ? "vault-full"
      : "vault-refused";

export class McpLoginVault {
  #listing = null;
  #listedAt = -Infinity;
  #listFailed = false;
  #sealing = new Map();

  /**
   * `store` the McpOAuthVault, `tokens` the token backend (file or vault, or null),
   * `forwarderSocket` the vault's forwarder socket of this instance, or null.
   */
  constructor({ store, tokens, forwarderSocket = null, log = console, now = Date.now }) {
    Object.assign(this, { store, tokens, forwarderSocket, log, now });
    // Why a put of a server's login failed, until its next try (memory only).
    this.reasons = new Map();
  }
  get vaultMode() {
    return this.tokens?.mode === "vault";
  }
  /** Whether the proxy can serve a login in the vault here. */
  get serves() {
    return this.vaultMode && !!this.forwarderSocket;
  }
  /** Why the vault takes no logins now, or null. */
  kindReason() {
    return (
      this.tokens.fileReasonFor(OAUTH_KIND) ??
      (this.forwarderSocket ? null : "no-forwarder")
    );
  }
  /** Whether the login of `serverId` is a marker (in any mode). */
  vaulted(serverId) {
    return !!loginRef(this.store.get(serverId));
  }

  /**
   * Moves the login of `serverId` into the vault: "vault" when it is a marker after
   * the call, "file" when it stays a file (or there is none), and always outside vault
   * mode. One seal per server at a time. Never throws.
   */
  async seal(serverId) {
    const outcome = await this.#queued(serverId);
    return outcome === "away" ? "file" : outcome;
  }
  // `seal`'s run, answering "away" (instead of "file") when the vault did not answer.
  #queued(serverId) {
    const previous = this.#sealing.get(serverId) ?? Promise.resolve();
    const run = previous.then(() => this.#seal(serverId));
    const settled = run.finally(() => {
      if (this.#sealing.get(serverId) === settled) this.#sealing.delete(serverId);
    });
    this.#sealing.set(serverId, settled);
    return run;
  }
  async #seal(serverId) {
    try {
      if (!this.vaultMode) return "file";
      const record = this.store.get(serverId);
      if (loginRef(record)) return "vault";
      if (!record?.tokens) return "file";
      if (this.kindReason() || loginFileReason(record, this.now())) return "file";
      return await this.#put(serverId, record);
    } catch {
      return "file";
    }
  }
  async #put(serverId, record) {
    const stale = staleLoginRef(record);
    const binding = loginBinding(record);
    let ref = null;
    let reason = null;
    let away = false;
    try {
      ref = await this.tokens.putLogin(binding, loginTokens(record, this.now()));
      if (!ref) reason = "vault-refused";
      else {
        const listed = (await this.tokens.list()).find((entry) => entry.ref === ref);
        const proven =
          listed?.kind === OAUTH_KIND &&
          listed.state === "ok" &&
          sameOAuthBinding(listed, binding);
        if (!proven) reason = "vault-unreachable";
        // False when the login changed meanwhile (tokens, URL, client or grant) or the
        // server renews it: the file stays.
        else if (this.store.seal(serverId, ref, record)) {
          this.reasons.delete(serverId);
          if (stale && stale !== ref) await this.drop(serverId, stale);
          return "vault";
        }
      }
    } catch (error) {
      reason = putReason(error);
      away = error?.code === "SSH_VAULT_UNREACHABLE";
    } finally {
      // A record no marker names goes again.
      if (ref && loginRef(this.store.get(serverId)) !== ref) await this.#remove(ref);
    }
    if (reason) this.#note(serverId, reason);
    if (loginRef(this.store.get(serverId))) return "vault";
    return away ? "away" : "file";
  }
  #note(serverId, reason) {
    if (this.reasons.get(serverId) === reason) return;
    this.reasons.set(serverId, reason);
    this.log.warn(
      `The OAuth login of MCP server ${serverId} stays in a file (${reason}).`,
    );
  }
  async #remove(ref) {
    try {
      await this.tokens?.remove(ref);
    } catch {
      // A record left behind goes with the start's reconciliation.
    }
  }

  /**
   * The start's move: `seal` for every file login with tokens, each whole or not at
   * all. A vault that does not answer ends the run (the rest is not tried) with one
   * warning. Never throws.
   */
  async moveAll() {
    let moved = 0;
    let left = 0;
    let away = false;
    for (const record of this.store.all()) {
      if (!record.tokens || loginRef(record)) continue;
      if (away) {
        left += 1;
        continue;
      }
      const outcome = await this.#queued(record.serverId);
      if (outcome === "vault") moved += 1;
      else {
        left += 1;
        away = outcome === "away";
      }
    }
    if (away)
      this.log.warn(
        "MCP OAuth logins stay in files until the next start: the key vault is not reachable.",
      );
    return { moved, left };
  }

  /**
   * Removes the vault record `ref` (by default the one the login of `serverId` names)
   * unless a marker still names it. Best effort.
   */
  async drop(serverId, ref = loginRef(this.store.get(serverId))) {
    if (!validRef(ref)) return;
    if (this.store.all().some((record) => loginRef(record) === ref)) return;
    await this.#remove(ref);
  }

  // Asks the vault for its list, one call shared by every caller; notes whether the
  // vault answered.
  #list() {
    return (this.#listing ??= Promise.resolve()
      .then(() => this.tokens.list())
      .then(
        () => (this.#listFailed = false),
        () => (this.#listFailed = true),
      )
      .finally(() => {
        this.#listedAt = this.now();
        this.#listing = null;
      }));
  }
  // `#list`, at most once per LIST_MS.
  async #fresh() {
    if (this.now() - this.#listedAt >= LIST_MS) await this.#list();
  }
  /** Forgets the last list: the proxy saw the vault answer `relogin`. */
  noteRelogin() {
    this.#listedAt = -Infinity;
  }
  // Why the vault serves no login here, or null.
  #unserved() {
    if (!this.vaultMode) return "no-vault";
    if (!this.forwarderSocket) return "no-forwarder";
    const reason = this.tokens.fileReasonFor(OAUTH_KIND);
    return unservedReasons.has(reason) ? reason : null;
  }

  /**
   * `{ refs, origin, socket }` of a login in the vault for `server` (its stored
   * definition); "missing" when the vault lacks the record, the record's kind or origin
   * differs, or the login was made for another URL; "update-needed" while the vault is
   * too old for logins; "no-vault" outside vault mode, without a forwarder socket, when
   * the vault serves this instance none, or when the vault never listed and does not
   * answer; null without a marker.
   */
  async target(server) {
    const record = this.store.get(server.id);
    const ref = loginRef(record);
    if (!ref) return null;
    if (!this.serves) return "no-vault";
    const origin = loginOrigin(server.url);
    if (record.url !== server.url || !origin) return "missing";
    if (this.tokens.holds(ref) === null) await this.#list();
    const held = this.tokens.holds(ref);
    if (held === null) return "no-vault";
    const unserved = this.#unserved();
    if (unserved) return unserved === "update-needed" ? unserved : "no-vault";
    const entry = held ? this.tokens.record(ref) : null;
    if (entry?.kind !== OAUTH_KIND || entry.origin !== origin) return "missing";
    return { refs: [ref], origin, socket: this.forwarderSocket };
  }

  // Why the file login `record` stays a file in vault mode, or null.
  #fileReason(record) {
    return (
      this.kindReason() ??
      loginFileReason(record, this.now()) ??
      this.reasons.get(record.serverId) ??
      null
    );
  }

  /**
   * The status of the login of `server` with `oauthStorage` and `oauthFileReason`.
   * `today` is the file's status (AgentPierMcpOAuth). A marker reads from the vault's
   * list: "connected" (storage "vault"), "login-required" when the vault needs a new
   * login (storage "vault") or lacks the record (storage "missing"), "unknown" with
   * storage "missing" and the reason while no vault serves it or its last list failed
   * ("vault-unreachable", until a list succeeds again). A file login reads
   * `today` with storage "file" and its reason in vault mode, without them otherwise.
   */
  async status(server, today = { oauthStatus: "unknown" }) {
    const record = this.store.get(server.id);
    const ref = loginRef(record);
    if (!ref) {
      const file = this.vaultMode && !!record?.tokens;
      return {
        ...today,
        oauthStorage: file ? "file" : null,
        oauthFileReason: file ? this.#fileReason(record) : null,
      };
    }
    let reason = this.#unserved();
    if (!reason) {
      await this.#fresh();
      reason =
        this.#unserved() ??
        (this.#listFailed || this.tokens.holds(ref) === null
          ? "vault-unreachable"
          : null);
    }
    if (reason)
      return { oauthStatus: "unknown", oauthStorage: "missing", oauthFileReason: reason };
    // A new login under way reads as such while the vault's one needs replacing.
    const required = today.oauthStatus === "login-pending" ? today.oauthStatus : null;
    const entry = this.tokens.holds(ref) ? this.tokens.record(ref) : null;
    if (record.url !== server.url || entry?.kind !== OAUTH_KIND)
      return {
        oauthStatus: required ?? "login-required",
        oauthStorage: "missing",
        oauthFileReason: null,
      };
    if (entry.state !== "ok")
      return {
        oauthStatus: required ?? "login-required",
        oauthStorage: "vault",
        oauthFileReason: null,
      };
    return {
      oauthStatus: "connected",
      ...expiryField(entry.expiresAt),
      oauthStorage: "vault",
      oauthFileReason: null,
    };
  }

  /**
   * The adapter of the start's reconciliation, status counts and take-in
   * (token-backend.js). `commit` is never used: the move is `moveAll`. `plaintext()`
   * has one entry per file login; one outside the vault's rules has no placement and
   * carries its own file reason as `loginReason` (loginFileReason), which the counts
   * name instead of "outside-limits" (vault-token-wiring.js tokenCounts). `takeIn(ref, secret, record)` (file mode)
   * turns the marker naming `ref` back into a file login with the exported record's
   * tokens, or into a logged-out one when the vault needed a new login. `markers()`
   * reads once the seals in flight settled: a server-side renewal's seal may run while
   * the start reconciles (the runtime proxy listens by then), and a record it put
   * before the reconciliation's list is then named by its marker or already removed;
   * one put after the list is not among those the reconciliation removes. Without the
   * login file the markers are unknown (TOKEN_STORE_ABSENT).
   */
  tokenStore() {
    const markers = async () => {
      await Promise.allSettled([...this.#sealing.values()]);
      if (!fs.existsSync(this.store.file)) throw absent();
      return this.store.all().map(loginRef).filter(Boolean);
    };
    return {
      kind: OAUTH_KIND,
      markers,
      markerGroups: async () => (await markers()).map((ref) => [ref]),
      plaintext: () =>
        this.store
          .all()
          .filter((record) => record.tokens && !loginRef(record))
          .map((record) => {
            const loginReason = loginFileReason(record, this.now());
            return {
              id: record.serverId,
              origin: loginOrigin(record.url),
              placement: loginReason ? null : OAUTH_PLACEMENT,
              secret: record.tokens.access_token,
              ...(loginReason && { loginReason }),
            };
          }),
      commit: () => false,
      settle: () => {},
      takeIn: (ref, _secret, exported) => this.#takeIn(ref, exported),
    };
  }
  #takeIn(ref, exported) {
    const record = this.store.all().find((entry) => loginRef(entry) === ref);
    const saved = oauthRecord(exported);
    if (!record || !saved || saved.ref !== ref) return false;
    if (saved.state !== "ok") {
      this.store.patch(record.serverId, { vault: undefined });
      return true;
    }
    const now = this.now();
    const tokens = {
      access_token: saved.access,
      refresh_token: saved.refresh,
      token_type: "Bearer",
      expires_in: Math.max(0, Math.round((saved.expiresAt - now) / 1000)),
      ...(saved.scope !== undefined && { scope: saved.scope }),
    };
    return this.store.unseal(record.serverId, tokens, now) !== null;
  }
}
