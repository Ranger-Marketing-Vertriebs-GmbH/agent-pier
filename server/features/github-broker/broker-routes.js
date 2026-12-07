// The broker's routing decision: which vault record answers an access token's request
// for a hostname. A token routes only the connections it was granted. A rejected mark
// (a 401 through the vault) is per connection and lives in memory; while it stands the
// connection's hosts go anonymous. A connection whose token is a file goes `own`: the
// caller's own Authorization is passed on. A connection in the vault with no record for
// the asked origin is refused, never anonymous or own. A door that passes GitHub's 401 on
// (gh, MCP) asks with `mark: false`: the mark is not applied there.
import { githubOrigins } from "../repositories/github-token-vault.js";

// A bare DNS name: labels of letters, digits and inner hyphens, no port, dot at the end,
// path or userinfo.
const DNS_NAME =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

export class BrokerRoutes {
  #accessTokens;
  #githubTokens;
  #repositories;
  #rejected = new Set();

  constructor({ accessTokens, githubTokens, repositories }) {
    this.#accessTokens = accessTokens;
    this.#githubTokens = githubTokens;
    this.#repositories = repositories;
  }

  granted(token) {
    return this.#accessTokens.resolve(token);
  }

  markRejected(credentialId) {
    this.#rejected.add(credentialId);
  }

  clearRejected(credentialId) {
    this.#rejected.delete(credentialId);
  }

  rejected(credentialId) {
    return this.#rejected.has(credentialId);
  }

  route(token, hostname, { mark = true } = {}) {
    const found = this.#accessTokens.resolve(token);
    if (!found || typeof hostname !== "string") return null;
    const host = hostname.toLowerCase();
    if (!DNS_NAME.test(host)) return null;
    for (const [key, credentialId] of Object.entries(found.grants.hosts ?? {})) {
      try {
        const route = this.#routeOne(found.holder, key, credentialId, host, mark);
        if (route !== undefined) return route;
      } catch {
        // A removed connection or an unreadable secret routes nothing; others still may.
      }
    }
    return null;
  }

  // undefined: this grant does not serve `host`; null: it does, but nothing may be sent.
  #routeOne(holder, key, credentialId, host, mark) {
    const connection = this.#repositories.credential(credentialId);
    if (!connection?.host || new URL(connection.host).hostname.toLowerCase() !== key)
      return;
    const origin = githubOrigins(connection.host).find(
      (o) => new URL(o).hostname === host,
    );
    if (!origin) return;
    const base = { holder, credentialId, origin };
    if (mark && this.#rejected.has(credentialId)) return { ...base, mode: "anonymous" };
    const refs = this.#githubTokens.refs(credentialId);
    if (refs) {
      const ref = refs[origin];
      return ref ? { ...base, mode: "vault", ref } : null;
    }
    return this.#repositories.secret(credentialId)?.token
      ? { ...base, mode: "own" }
      : null;
  }
}
