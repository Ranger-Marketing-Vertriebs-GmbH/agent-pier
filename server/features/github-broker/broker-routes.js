// The broker's routing decision: which vault record answers an access token's request
// for a hostname. A token routes only the connections it was granted. A rejected mark
// (a 401 through the vault) is per connection and lives in memory; while it stands the
// connection's hosts go anonymous. A connection whose token is a file goes `own`: the
// caller's own Authorization is passed on. A connection in the vault with no record for
// the asked origin is refused, never anonymous or own.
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

  route(token, hostname) {
    const found = this.#accessTokens.resolve(token);
    if (!found || typeof hostname !== "string") return null;
    const host = hostname.toLowerCase();
    if (!DNS_NAME.test(host)) return null;
    for (const credentialId of new Set(Object.values(found.grants.hosts ?? {}))) {
      const origin = this.#originOf(credentialId, host);
      if (!origin) continue;
      const base = { holder: found.holder, credentialId, origin };
      if (this.#rejected.has(credentialId)) return { ...base, mode: "anonymous" };
      const refs = this.#githubTokens.refs(credentialId);
      if (refs) {
        const ref = refs[origin];
        return ref ? { ...base, mode: "vault", ref } : null;
      }
      return this.#repositories.secret(credentialId)?.token
        ? { ...base, mode: "own" }
        : null;
    }
    return null;
  }

  // The origin of the connection that serves `host`, or null (connection gone, host not its).
  #originOf(credentialId, host) {
    const connection = this.#repositories.credential(credentialId);
    if (!connection?.host) return null;
    try {
      return (
        githubOrigins(connection.host).find((o) => new URL(o).hostname === host) ?? null
      );
    } catch {
      return null;
    }
  }
}
