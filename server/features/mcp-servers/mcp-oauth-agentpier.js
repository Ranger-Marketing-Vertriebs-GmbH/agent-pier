import path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { privateDirectory, readJSON, writePrivateText } from "../../lib/storage.js";
import { oauthFetch } from "./oauth-fetch.js";
import { validRef } from "../ssh/vault-token-wire.js";
import { expiryField, loginRef, staleLoginRef } from "./mcp-login-rules.js";

// OAuth logins of central MCP servers that AgentPier runs and holds itself (MCP SDK
// `auth()`: RFC 9728 protected resource metadata, RFC 8414 discovery, RFC 7591
// dynamic client registration as a public client, PKCE S256, RFC 8707 resource),
// returning to AgentPier's existing callback (oauth-redirect.js). AgentPier is the
// only refresher of these tokens; both runtimes reach the server through the MCP
// proxy (mcp-proxy.js) with a credential for that server alone. Every request of the
// flow, on a login and on a renewal, passes the address check of oauth-fetch.js: the
// server's metadata names the URLs AgentPier fetches.
//
// The vault (<data>/model-logins/mcp-oauth.json, owner-only) keeps per server id the
// server's name and URL the login is for, the client registration and its redirect
// URL, the tokens, and `grant`: where the last token request of the login went (its
// token endpoint and the `resource` it sent). A record exists from the first completed
// login on: the server is then AgentPier's ("held") and stays so after a logout, so it
// never goes back to an OpenClaw login. Pending logins live in memory only, like before.
//
// A login the key vault holds (mcp-login-vault.js) is a marker instead: the record
// without `tokens` and `obtainedAt`, with `vault: { ref }` naming the vault record. The
// vault renews it; the server never does, and never reads it as logged out
// (`token()` throws IN_VAULT). An older AgentPier reads a marker as held and logged out.
// A record with tokens is a file login even when it still names a vault record (an
// older AgentPier kept `vault` through a new login); its next write drops that member.

const refreshSkewMs = 30_000;
export const pendingMs = 10 * 60 * 1000;

const clean = (record) => {
  const out = {};
  for (const [key, value] of Object.entries(record))
    if (value !== undefined) out[key] = value;
  return out;
};

export class McpOAuthVault {
  #renewals = new Map(); // serverId -> server-side renewals running
  constructor({ dataDir }) {
    this.file = path.join(dataDir, "model-logins", "mcp-oauth.json");
    const saved = readJSON(this.file, { servers: [] });
    this.records = new Map(
      (Array.isArray(saved?.servers) ? saved.servers : [])
        .filter((r) => typeof r?.serverId === "string")
        .map((r) => [r.serverId, r]),
    );
  }
  // Durable: a seal's marker must outlive a power cut the vault's renewal survives.
  #persist() {
    privateDirectory(path.dirname(this.file));
    const servers = [...this.records.values()];
    const text = JSON.stringify({ version: 1, servers }, null, 2);
    writePrivateText(this.file, text + "\n", 0o600, { durable: true });
  }
  get(serverId) {
    return this.records.get(serverId) || null;
  }
  /** Whether AgentPier holds this server's login (from its first login on). */
  held(serverId) {
    return this.records.get(serverId)?.held === true;
  }
  patch(serverId, patch) {
    const record = this.records.get(serverId);
    const stale = staleLoginRef(record) && { vault: undefined };
    const next = clean({ ...record, ...stale, serverId, ...patch });
    this.records.set(serverId, next);
    this.#persist();
    return next;
  }
  remove(serverId) {
    if (this.records.delete(serverId)) this.#persist();
  }
  all() {
    return [...this.records.values()];
  }
  /**
   * Marks a server-side renewal of `serverId` as running until the returned function
   * is called: no seal lands meanwhile.
   */
  renewal(serverId) {
    this.#renewals.set(serverId, (this.#renewals.get(serverId) ?? 0) + 1);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      const left = this.#renewals.get(serverId) - 1;
      if (left > 0) this.#renewals.set(serverId, left);
      else this.#renewals.delete(serverId);
    };
  }
  /**
   * Replaces the tokens of `serverId` by the marker of vault record `ref`, only while
   * the record still is `expected` (the one put into the vault: its tokens, URL, client
   * id and grant) and no server-side renewal of it runs; else false.
   */
  seal(serverId, ref, expected) {
    const record = this.records.get(serverId);
    if (
      !validRef(ref) ||
      !record?.tokens ||
      this.#renewals.has(serverId) ||
      !isDeepStrictEqual(record.tokens, expected?.tokens) ||
      record.url !== expected.url ||
      record.client?.info?.client_id !== expected.client?.info?.client_id ||
      !isDeepStrictEqual(record.grant, expected.grant)
    )
      return false;
    const { name, url, client, grant } = record;
    this.records.set(
      serverId,
      clean({ serverId, name, url, held: true, client, grant, vault: { ref } }),
    );
    this.#persist();
    return true;
  }
  /** Turns a marker back into a file login with `tokens` (the vault's take-in). */
  unseal(serverId, tokens, obtainedAt) {
    if (!this.records.has(serverId)) return null;
    return this.patch(serverId, { tokens, obtainedAt, vault: undefined });
  }
}

const tokenGrants = new Set(["authorization_code", "refresh_token"]);

/**
 * The grant type, token endpoint and `resource` of a token request (`init` of a POST
 * with a form body), or null.
 */
function tokenRequestOf(input, init) {
  if (String(init?.method).toUpperCase() !== "POST") return null;
  const body = init.body;
  const form =
    body instanceof URLSearchParams
      ? body
      : typeof body === "string"
        ? new URLSearchParams(body)
        : null;
  if (!form || !tokenGrants.has(form.get("grant_type"))) return null;
  const url = typeof input === "string" || input instanceof URL ? input : input?.url;
  const resource = form.get("resource");
  return {
    type: form.get("grant_type"),
    tokenEndpoint: new URL(url).href,
    ...(resource && { resource }),
  };
}

// Answers of the token endpoint that say nothing about the refresh token: no answer
// (fetch's TypeError), a server failure, "slow down", a 2xx the SDK could not read, or
// an OAuth error of the server itself. The SDK reads some of them (`server_error`, a
// body that is no OAuth error) as a refused refresh and asks for a browser.
const passingErrors = new Set(["server_error", "temporarily_unavailable"]);
async function passing(response) {
  const { status } = response;
  if (status < 300 || status >= 500 || status === 408 || status === 429) return true;
  const answer = await response
    .clone()
    .json()
    .catch(() => null);
  return passingErrors.has(answer?.error);
}

/**
 * The SDK's OAuthClientProvider over one server's vault record. A renewal's provider
 * (`renews`: the tokens it renews) sends and writes nothing, and registers no client,
 * once the record's tokens are no longer those (a logout, a removal or a new login
 * came first). A marker does not count: the renewal's rotated tokens are then the live
 * ones and land over it. A login's provider (`login`) neither renews nor drops the
 * tokens held, and keeps the client it uses (a new registration in `client`, a stored
 * one in `used`) for its pending login, whose completion writes it with its tokens.
 */
class VaultProvider {
  constructor(
    vault,
    server,
    { redirectUrl, state, verifier, renews, login, client } = {},
  ) {
    Object.assign(this, { vault, server, redirect: redirectUrl, stateValue: state });
    Object.assign(this, { verifier, renews, login, client });
    this.authorizationUrl = null;
  }
  /** Whether this renewal's tokens were replaced or dropped meanwhile. */
  get overtaken() {
    if (!this.renews) return false;
    const record = this.vault.get(this.server.id);
    if (loginRef(record)) return false;
    return !isDeepStrictEqual(record?.tokens, this.renews);
  }
  get redirectUrl() {
    return this.redirect;
  }
  get clientMetadata() {
    return {
      client_name: "AgentPier",
      redirect_uris: this.redirect ? [this.redirect] : [],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(this.server.oauthScope && { scope: this.server.oauthScope }),
    };
  }
  state() {
    return this.stateValue;
  }
  // A registration is kept for the redirect and URL it was made for; a new one of
  // either registers again (the authorization server knows only the old redirect).
  clientInformation() {
    if (this.overtaken) throw failure("OVERTAKEN");
    if (this.client) return this.client.info;
    const record = this.vault.get(this.server.id);
    const client = record?.client;
    if (!client || client.url !== this.server.url) return undefined;
    if (this.redirect && client.redirectUrl !== this.redirect) return undefined;
    // A login keeps the stored client it starts with for its completion.
    if (this.login) this.used = client;
    return client.info;
  }
  saveClientInformation(info) {
    if (this.overtaken) return;
    const client = { info, redirectUrl: this.redirect, url: this.server.url };
    if (this.login || this.client) this.client = client;
    else this.vault.patch(this.server.id, { client });
  }
  // A marker has no tokens here: the server never renews a login the vault holds. An
  // overtaken renewal sends no refresh token: only the one it renews was its own.
  tokens() {
    const record = this.vault.get(this.server.id);
    if (this.login || loginRef(record) || this.overtaken) return undefined;
    return record?.url === this.server.url ? record.tokens : undefined;
  }
  // A new login over a marker is a file login again until it is sealed anew;
  // `replaced` keeps the ref of the marker (or stale ref) it replaced, whose record goes
  // after it.
  saveTokens(tokens) {
    if (this.overtaken) return void (this.discarded = true);
    const record = this.vault.get(this.server.id);
    this.replaced = loginRef(record) ?? staleLoginRef(record) ?? this.replaced;
    this.vault.patch(this.server.id, {
      tokens,
      obtainedAt: Date.now(),
      name: this.server.name,
      url: this.server.url,
      held: true,
      relogin: undefined,
      vault: undefined,
      ...(this.client && { client: this.client }),
      ...(this.grant && { grant: this.grant }),
    });
  }
  redirectToAuthorization(url) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier) {
    this.verifier = verifier;
  }
  codeVerifier() {
    if (!this.verifier) throw new Error("No code verifier");
    return this.verifier;
  }
  invalidateCredentials(scope) {
    const record = this.vault.get(this.server.id);
    if (!record || this.overtaken) return;
    if (scope === "all" || scope === "client") {
      this.client = undefined;
      if (!this.login) this.vault.patch(this.server.id, { client: undefined });
    }
    if ((scope === "all" || scope === "tokens") && !this.login)
      this.vault.patch(this.server.id, { tokens: undefined, obtainedAt: undefined });
  }
}

const failure = (code) => Object.assign(new Error(code), { code });

export class AgentPierMcpOAuth {
  #refreshing = new Map();
  constructor({
    dataDir,
    vault = new McpOAuthVault({ dataDir }),
    logins = null,
    fetch,
    lookup,
    now = Date.now,
  }) {
    // `fetch` and `lookup` replace the checked request and the DNS lookup in tests;
    // `logins` is the login vault (mcp-login-vault.js) in vault mode.
    Object.assign(this, { vault, logins, fetchFn: fetch, lookup, now });
    // state -> { serverId, name, url, verifier, redirectUrl, client, startedAt }
    this.pending = new Map();
  }
  held(serverId) {
    return this.vault.held(serverId);
  }
  // Each token request notes its endpoint and resource on `provider`, which stores
  // them with the tokens it saves; a refresh notes whether its answer was a passing
  // failure (`provider.passing`).
  #options(server, provider, extra = {}) {
    const checked = oauthFetch(server.url, {
      ...(this.lookup && { lookup: this.lookup }),
      ...(this.fetchFn && { send: (url, init) => this.fetchFn(url, init) }),
    });
    return {
      serverUrl: server.url,
      ...(server.oauthScope && { scope: server.oauthScope }),
      fetchFn: async (input, init) => {
        const request = tokenRequestOf(input, init);
        if (!request) return checked(input, init);
        const { type, ...grant } = request;
        provider.grant = grant;
        if (type !== "refresh_token") return checked(input, init);
        let response;
        try {
          response = await checked(input, init);
        } catch (error) {
          provider.passing = error instanceof TypeError;
          throw error;
        }
        provider.passing = await passing(response);
        return response;
      },
      ...extra,
    };
  }
  /**
   * Starts a login of `server` (its stored definition) returning to `redirectUrl`:
   * `{ authorizationUrl, state }`, or `{ connected: true }` when a renewal of the
   * tokens AgentPier holds was enough. That renewal is the proxy's (`#renew`).
   */
  async start(server, { redirectUrl }) {
    for (const [state, login] of this.pending)
      if (login.serverId === server.id) this.pending.delete(state);
    const record = this.vault.get(server.id);
    if (!loginRef(record) && record?.url === server.url && record.tokens?.refresh_token)
      try {
        await this.#renew(server);
        const renewed = this.vault.get(server.id);
        if (renewed?.tokens || loginRef(renewed)) return { connected: true };
      } catch {
        // Refused, failed or ended meanwhile: a new login in the browser.
      }
    const state = randomUUID();
    const provider = new VaultProvider(this.vault, server, {
      redirectUrl,
      state,
      login: true,
    });
    let result;
    try {
      result = await auth(provider, this.#options(server, provider));
    } catch (error) {
      throw Object.assign(failure("oauth-failed"), { cause: error });
    }
    // Only a flow without a browser (no redirect URL) ends here.
    if (result === "AUTHORIZED") {
      await this.#settle(server.id, provider);
      return { connected: true };
    }
    this.pending.set(state, {
      serverId: server.id,
      name: server.name,
      url: server.url,
      verifier: provider.verifier,
      redirectUrl,
      client: provider.client ?? provider.used,
      startedAt: this.now(),
    });
    return { authorizationUrl: provider.authorizationUrl.href, state };
  }
  /** The pending login of `state` (single use), or null. */
  take(state) {
    const login = typeof state === "string" ? this.pending.get(state) : undefined;
    if (!login) return null;
    this.pending.delete(state);
    return this.now() - login.startedAt < pendingMs ? login : null;
  }
  pendingFor(serverId) {
    for (const login of this.pending.values())
      if (login.serverId === serverId && this.now() - login.startedAt < pendingMs)
        return login;
    return null;
  }
  /**
   * Exchanges the code of a taken login for tokens with the client it started with;
   * the server becomes held. A refused exchange drops neither the tokens nor the
   * client held (a login's provider).
   */
  async complete(login, server, code) {
    const provider = new VaultProvider(this.vault, server, {
      redirectUrl: login.redirectUrl,
      verifier: login.verifier,
      client: login.client,
      login: true,
    });
    const result = await auth(
      provider,
      this.#options(server, provider, { authorizationCode: code }),
    );
    if (result !== "AUTHORIZED") throw failure("oauth-failed");
    await this.#settle(server.id, provider);
  }
  // After tokens were saved: the login moves into the key vault (in vault mode), and
  // the record of a marker they replaced goes. Never throws.
  async #settle(serverId, provider) {
    if (!this.logins) return;
    await this.logins.seal(serverId);
    if (provider.replaced) await this.logins.drop(serverId, provider.replaced);
  }
  /** Drops the tokens; the server stays AgentPier's and needs a new login. */
  async logout(serverId) {
    const record = this.vault.get(serverId);
    const ref = loginRef(record) ?? staleLoginRef(record);
    if (this.vault.get(serverId))
      this.vault.patch(serverId, {
        tokens: undefined,
        obtainedAt: undefined,
        vault: undefined,
      });
    for (const [state, login] of this.pending)
      if (login.serverId === serverId) this.pending.delete(state);
    if (ref) await this.logins?.drop(serverId, ref);
  }
  /** Forgets the server altogether (deleted, renamed or moved to another URL). */
  async forget(serverId) {
    const record = this.vault.get(serverId);
    const ref = loginRef(record) ?? staleLoginRef(record);
    this.vault.remove(serverId);
    for (const [state, login] of this.pending)
      if (login.serverId === serverId) this.pending.delete(state);
    if (ref) await this.logins?.drop(serverId, ref);
  }
  #expiresAt(record) {
    const lifetime = Number(record?.tokens?.expires_in);
    return Number.isFinite(lifetime) && record.obtainedAt
      ? record.obtainedAt + lifetime * 1000
      : Infinity;
  }
  /**
   * "connected", "login-pending", "login-required" or "not-connected", and expiry; with
   * a login vault a promise of that with `oauthStorage` and `oauthFileReason`
   * (mcp-login-vault.js), which also reads a login in the key vault.
   */
  status(server) {
    const today = this.#fileStatus(server);
    return this.logins ? this.logins.status(server, today) : today;
  }
  #fileStatus(server) {
    const record = this.vault.get(server.id);
    // A login in the vault: only the login vault can tell its state.
    if (loginRef(record) && !this.pendingFor(server.id))
      return { oauthStatus: "unknown" };
    const tokens = record?.url === server.url ? record.tokens : null;
    if (tokens?.access_token)
      return {
        oauthStatus: "connected",
        ...expiryField(this.#expiresAt(record)),
      };
    if (this.pendingFor(server.id)) return { oauthStatus: "login-pending" };
    return { oauthStatus: record?.held ? "login-required" : "not-connected" };
  }
  /**
   * The access token of `server` for the proxy, renewed first when it expires within
   * 30 seconds or when `stale` (the token an upstream answered 401 to) is still the
   * current one. Concurrent callers share one renewal. Throws LOGIN_REQUIRED when
   * only a new login helps, IN_VAULT when the key vault holds the login.
   */
  async token(server, { stale } = {}) {
    const record = this.vault.get(server.id);
    if (loginRef(record)) throw failure("IN_VAULT");
    const tokens = record?.url === server.url ? record.tokens : null;
    if (!tokens?.access_token) throw failure("LOGIN_REQUIRED");
    const due = this.#expiresAt(record) - this.now() < refreshSkewMs;
    if (!due && !(stale && stale === tokens.access_token)) return tokens.access_token;
    if (!tokens.refresh_token) {
      if (due) throw failure("LOGIN_REQUIRED");
      return tokens.access_token;
    }
    await this.#renew(server);
    // The renewed login moved into the key vault (#settle): signed in, just not here.
    if (loginRef(this.vault.get(server.id))) throw failure("IN_VAULT");
    const next = this.vault.get(server.id)?.tokens;
    if (!next?.access_token) throw failure("LOGIN_REQUIRED");
    return next.access_token;
  }
  // Every server-side renewal of one login is one flight: a rotating refresh token
  // is sent once.
  #renew(server) {
    if (!this.#refreshing.has(server.id))
      this.#refreshing.set(
        server.id,
        this.#refresh(server).finally(() => this.#refreshing.delete(server.id)),
      );
    return this.#refreshing.get(server.id);
  }
  // A marker never starts a renewal, and no seal lands while one runs (`renewal`): the
  // check and the mark happen before the first await. A logout, a removal or a new
  // login during the renewal wins: its tokens are not written (`overtaken`).
  async #refresh(server) {
    const record = this.vault.get(server.id);
    if (loginRef(record)) throw failure("IN_VAULT");
    // The registration's redirect: without one the SDK runs a non-interactive grant.
    const provider = new VaultProvider(this.vault, server, {
      redirectUrl: record?.client?.redirectUrl,
      renews: record?.tokens,
    });
    const renewed = this.vault.renewal(server.id);
    let result;
    try {
      result = await auth(provider, this.#options(server, provider));
    } catch (error) {
      // The tokens changed meanwhile: the caller reads the ones held now.
      if (provider.overtaken) return;
      // A revoked or reused refresh token: the SDK invalidated the tokens.
      if (!this.vault.get(server.id)?.tokens) throw failure("LOGIN_REQUIRED");
      throw Object.assign(failure("REFRESH_FAILED"), { cause: error });
    } finally {
      renewed();
    }
    if (result === "AUTHORIZED") {
      if (!provider.discarded) await this.#settle(server.id, provider);
      return;
    }
    // The tokens changed meanwhile (the SDK dropped refused ones, or a logout).
    if (provider.overtaken) return;
    // The SDK asked for a browser. After a passing failure of the token endpoint the
    // tokens stay for the next try; else the refresh token was refused (or not sent).
    if (provider.passing) throw failure("REFRESH_FAILED");
    this.vault.patch(server.id, { tokens: undefined, obtainedAt: undefined });
    throw failure("LOGIN_REQUIRED");
  }
}
