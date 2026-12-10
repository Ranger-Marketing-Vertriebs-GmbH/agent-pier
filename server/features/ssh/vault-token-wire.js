// What the vault's HTTP forwarder and the server agree on: the names of the control
// and failure headers, the token record and how it is validated, and where the
// forwarder socket of an instance lives. Shared by the daemon (which enforces the
// rules) and the server (which decides "outside the vault's limits" with them), so it
// imports node builtins only.
import path from "node:path";

export const VAULT_TOKEN_PLACEHOLDER = "AGENTPIER_VAULT_TOKEN";
export const VAULT_TOKEN_HEADER = "AgentPier-Vault-Token";
export const VAULT_ERROR_HEADER = "AgentPier-Vault-Error";
export const VAULT_TOKEN_PATH = "/.vault/tokens";
/** Answer header: the generation of an oauth record the answer was produced with. */
export const VAULT_GENERATION_HEADER = "AgentPier-Vault-Generation";
/** Request header: the generation of an oauth record the caller asks to renew. */
export const VAULT_RENEW_HEADER = "AgentPier-Vault-Renew";

/** The failure codes of the vault's own errors and their status codes. */
export const VAULT_ERRORS = Object.freeze({
  "unknown-token": 404,
  "bad-request": 400,
  unreachable: 502,
  tls: 502,
  timeout: 504,
  "too-large": 413,
  busy: 503,
  reflected: 502,
  relogin: 502,
  "refresh-failed": 502,
  "access-denied": 403,
});

export const tokenLimits = Object.freeze({
  maxTokens: 2000,
  maxKindLength: 32,
  maxPrefixLength: 32,
  maxHeaderSecretBytes: 16384,
  maxPathSecretLength: 4096,
  maxHeaderNameLength: 64,
  maxOriginLength: 300,
});

// The same limit as vault-relay-wire.js (macOS 104 bytes with NUL, Linux 108).
const MAX_SOCKET_PATH_BYTES = 103;
const agentSuffix = ".sock";
const forwarderSuffix = ".http.sock";

const refPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const kindPattern = /^[a-z0-9-]{1,32}$/;
const headerNamePattern = /^[!#$%&'*+.^_`|~0-9a-z-]+$/;
const printable = /^[\x20-\x7e]*$/;
const pathPrefixPattern = /^[A-Za-z0-9._-]*$/;
const pathSecretPattern = /^[A-Za-z0-9._~:-]+$/;
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const refusedHeaders = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "upgrade",
  "te",
  "trailer",
  "expect",
  "proxy-authorization",
  // Set or dropped by the forwarder itself.
  "accept-encoding",
  "keep-alive",
  VAULT_TOKEN_HEADER.toLowerCase(),
  VAULT_ERROR_HEADER.toLowerCase(),
  VAULT_GENERATION_HEADER.toLowerCase(),
  VAULT_RENEW_HEADER.toLowerCase(),
]);

/** The forwarder socket beside an instance's agent socket, or null when it cannot be one. */
export function forwarderSocketFor(agentSocket) {
  if (typeof agentSocket !== "string" || !path.isAbsolute(agentSocket)) return null;
  if (!agentSocket.endsWith(agentSuffix)) return null;
  const socket = `${agentSocket.slice(0, -agentSuffix.length)}${forwarderSuffix}`;
  return Buffer.byteLength(socket) > MAX_SOCKET_PATH_BYTES ? null : socket;
}

export const validRef = (value) => typeof value === "string" && refPattern.test(value);
/** `ref` when valid; else a TypeError that names no value. */
export function checkedRef(ref) {
  if (!validRef(ref)) throw new TypeError("Invalid token ref");
  return ref;
}

export const validKind = (value) => typeof value === "string" && kindPattern.test(value);

/** The most refs one forward names in `AgentPier-Vault-Token`, comma-separated. */
export const MAX_FORWARD_REFS = 16;

/** The refs of a control header value (1 to MAX_FORWARD_REFS distinct ones), or null. */
export function forwardRefs(value) {
  if (typeof value !== "string") return null;
  const refs = value.split(",");
  if (refs.length > MAX_FORWARD_REFS || !refs.every(validRef)) return null;
  return new Set(refs).size === refs.length ? refs : null;
}

/** The origin when it is an https origin or a loopback http origin in canonical form. */
export function tokenOrigin(value) {
  if (typeof value !== "string" || value.length > tokenLimits.maxOriginLength)
    return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== value) return null;
  if (url.protocol === "https:") return value;
  if (url.protocol === "http:" && loopbackHosts.has(url.hostname)) return value;
  return null;
}

/** A fresh placement object with exactly its members, or null. */
export function tokenPlacement(value) {
  if (!value || typeof value !== "object") return null;
  const { prefix } = value;
  if (typeof prefix !== "string" || prefix.length > tokenLimits.maxPrefixLength)
    return null;
  if (value.in === "header") {
    const { name } = value;
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      name.length > tokenLimits.maxHeaderNameLength ||
      !headerNamePattern.test(name) ||
      refusedHeaders.has(name) ||
      !printable.test(prefix)
    )
      return null;
    return { in: "header", name, prefix };
  }
  if (value.in === "path") {
    if (!pathPrefixPattern.test(prefix)) return null;
    return { in: "path", prefix };
  }
  return null;
}

/**
 * The shortest token a record of kind github carries inside its `Basic` value: the
 * forwarder's reflected check looks for that token in every answer header, which a
 * shorter one would match by chance.
 */
export const MIN_GITHUB_TOKEN_LENGTH = 4;

// Whether a github secret is a `Basic` value whose token the server's own validation
// takes (repository-store.js tokenValue: trimmed, no control characters, at most 16384
// characters) and is MIN_GITHUB_TOKEN_LENGTH long at least.
function validGithubSecret(secret) {
  const token = basicToken(secret);
  return (
    typeof token === "string" &&
    token.length >= MIN_GITHUB_TOKEN_LENGTH &&
    token.length <= 16384 &&
    token === token.trim() &&
    !/[\x00-\x1f\x7f]/.test(token)
  );
}

/** The kind of a provider's model key (an API key that model calls carry). */
export const MODEL_KEY_KIND = "model-key";

/**
 * The shortest model key: the forwarder's reflected check looks for the key in every
 * answer header, which a shorter one (a dummy key of a local endpoint) would match by
 * chance.
 */
export const MIN_MODEL_KEY_LENGTH = 8;

/** The kind of an agent's own Telegram bot token (in the path, after `bot`). */
export const AGENT_TELEGRAM_KIND = "agent-telegram";
/** The kind of the Deepgram key. */
export const DEEPGRAM_KIND = "deepgram";
/** The kind of the Brave Search key. */
export const BRAVE_KIND = "brave";
/** The kinds of the agents' service keys. */
export const SERVICE_KEY_KINDS = Object.freeze([
  AGENT_TELEGRAM_KIND,
  DEEPGRAM_KIND,
  BRAVE_KIND,
]);
/** The shortest service key, for the same reason as MIN_MODEL_KEY_LENGTH. */
export const MIN_SERVICE_KEY_LENGTH = 8;

/**
 * The kind of one header value of an MCP server: the whole value, without a prefix.
 * Several of them, one per header, may go into one forward.
 */
export const MCP_HEADER_KIND = "mcp-header";
/**
 * MCP header values up to this length are not looked for in answer headers: a short
 * value such as `application/json` would match by chance.
 */
export const MAX_UNCHECKED_MCP_HEADER_LENGTH = 16;

/**
 * Whether the secret fits the placement (and for kind github, validGithubSecret; for
 * kind model-key, MIN_MODEL_KEY_LENGTH; for the service kinds, MIN_SERVICE_KEY_LENGTH).
 */
export function validSecret(placement, secret, kind) {
  if (typeof secret !== "string" || !placement) return false;
  if (kind === "github" && !validGithubSecret(secret)) return false;
  if (kind === MODEL_KEY_KIND && secret.length < MIN_MODEL_KEY_LENGTH) return false;
  if (SERVICE_KEY_KINDS.includes(kind) && secret.length < MIN_SERVICE_KEY_LENGTH)
    return false;
  if (placement.in === "header") {
    return (
      secret.length >= 1 &&
      secret.length <= tokenLimits.maxHeaderSecretBytes &&
      printable.test(secret) &&
      secret === secret.trim()
    );
  }
  if (placement.in === "path") {
    // prefix + secret becomes one path segment: "." and ".." would be dot segments.
    const segment = `${placement.prefix}${secret}`;
    return (
      segment !== "." &&
      segment !== ".." &&
      secret.length <= tokenLimits.maxPathSecretLength &&
      pathSecretPattern.test(secret)
    );
  }
  return false;
}

/** The binding (origin and placement) of a record or binding, or null. */
export function tokenBinding(value) {
  if (!value || typeof value !== "object") return null;
  const origin = tokenOrigin(value.origin);
  const placement = tokenPlacement(value.placement);
  return origin && placement ? { origin, placement } : null;
}

/** Whether two records or bindings share origin and placement. */
export function sameBinding(a, b) {
  const left = tokenBinding(a);
  const right = tokenBinding(b);
  if (!left || !right) return false;
  return (
    left.origin === right.origin &&
    JSON.stringify(left.placement) === JSON.stringify(right.placement)
  );
}

/** The record as stored (fresh object, known members only), or null. */
export function tokenRecord(value) {
  if (!value || typeof value !== "object") return null;
  const { ref, kind, origin, placement, secret } = value;
  const binding = tokenBinding({ origin, placement });
  if (!binding || !validRef(ref) || !validKind(kind)) return null;
  // An oauth record exists from record version 2 on only (see oauthRecord).
  if (kind === OAUTH_KIND) return null;
  if (
    kind === MCP_HEADER_KIND &&
    (binding.placement.in !== "header" || binding.placement.prefix !== "")
  )
    return null;
  if (!validSecret(binding.placement, secret, kind)) return null;
  return { ref, kind, origin: binding.origin, placement: binding.placement, secret };
}

const base64Pattern = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * The password of a pre-encoded `Basic` value (base64 of `user:password`), or null
 * when the value is no canonical base64 of such a pair or the password is empty.
 */
export function basicToken(secret) {
  if (typeof secret !== "string" || secret.length % 4 !== 0) return null;
  if (!base64Pattern.test(secret)) return null;
  const bytes = Buffer.from(secret, "base64");
  if (bytes.toString("base64") !== secret) return null;
  const text = bytes.toString("utf8");
  const colon = text.indexOf(":");
  if (colon === -1 || colon === text.length - 1) return null;
  return text.slice(colon + 1);
}

/** The kind of an MCP server's OAuth login: an access token the vault also renews. */
export const OAUTH_KIND = "oauth";
/** The record version of the kind oauth (a version 1 record of it does not exist). */
export const OAUTH_RECORD_VERSION = 2;
/** The placement of every oauth record: `Authorization: Bearer <access token>`. */
export const OAUTH_PLACEMENT = Object.freeze({
  in: "header",
  name: "authorization",
  prefix: "Bearer ",
});
/** The shortest access or refresh token, for the same reason as MIN_MODEL_KEY_LENGTH. */
export const MIN_OAUTH_TOKEN_LENGTH = 8;

export const oauthLimits = Object.freeze({
  maxRefreshLength: 16384,
  maxClientIdLength: 512,
  maxUrlLength: 2048,
  maxScopeLength: 2048,
});

const controlCharacters = /[\x00-\x1f\x7f]/;

/**
 * The URL as given when it is an absolute https URL (or http on a loopback host)
 * without whitespace, control characters, credentials or fragment; else null.
 * (URL parsing strips tabs and line breaks silently, so they are refused first.)
 */
function absoluteUrl(value) {
  if (typeof value !== "string" || value.length > oauthLimits.maxUrlLength) return null;
  if (controlCharacters.test(value) || value.includes(" ") || value.includes("#"))
    return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;
  if (url.protocol === "https:") return value;
  if (url.protocol === "http:" && loopbackHosts.has(url.hostname)) return value;
  return null;
}

/** The token endpoint under the rules of absoluteUrl, as given; else null. */
export function tokenEndpoint(value) {
  return absoluteUrl(value);
}

/** The OAuth binding (origin, endpoint, client, optional resource and scope), or null. */
export function oauthBinding(value) {
  if (!value || typeof value !== "object") return null;
  const origin = tokenOrigin(value.origin);
  const endpoint = tokenEndpoint(value.tokenEndpoint);
  const { clientId, resource, scope } = value;
  if (!origin || !endpoint) return null;
  if (
    typeof clientId !== "string" ||
    clientId.length < 1 ||
    clientId.length > oauthLimits.maxClientIdLength ||
    !printable.test(clientId)
  )
    return null;
  const binding = { origin, tokenEndpoint: endpoint, clientId };
  if (resource !== undefined) {
    if (!absoluteUrl(resource)) return null;
    binding.resource = resource;
  }
  if (scope !== undefined) {
    if (
      typeof scope !== "string" ||
      scope.length > oauthLimits.maxScopeLength ||
      !printable.test(scope)
    )
      return null;
    binding.scope = scope;
  }
  return binding;
}

/** Whether two OAuth bindings agree in all five members. */
export function sameOAuthBinding(a, b) {
  const left = oauthBinding(a);
  const right = oauthBinding(b);
  if (!left || !right) return false;
  return ["origin", "tokenEndpoint", "clientId", "resource", "scope"].every(
    (key) => left[key] === right[key],
  );
}

/** The token pair of an oauth record (fresh object), or null. */
export function oauthTokens(value) {
  if (!value || typeof value !== "object") return null;
  const { access, refresh, expiresAt } = value;
  if (!validSecret(OAUTH_PLACEMENT, access) || access.length < MIN_OAUTH_TOKEN_LENGTH)
    return null;
  if (
    typeof refresh !== "string" ||
    refresh.length < MIN_OAUTH_TOKEN_LENGTH ||
    refresh.length > oauthLimits.maxRefreshLength ||
    controlCharacters.test(refresh)
  )
    return null;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) return null;
  return { access, refresh, expiresAt };
}

/** The list form of an oauth record (no tokens), or null. */
export function oauthListed(value) {
  if (!value || typeof value !== "object") return null;
  const { ref, generation, state, expiresAt } = value;
  const binding = oauthBinding(value);
  if (!binding || !validRef(ref)) return null;
  if (!Number.isSafeInteger(generation) || generation < 1) return null;
  if (state !== "ok" && state !== "relogin") return null;
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= 0) return null;
  return {
    ref,
    kind: OAUTH_KIND,
    placement: OAUTH_PLACEMENT,
    ...binding,
    expiresAt,
    generation,
    state,
  };
}

/** The oauth record as stored (fresh object, known members only), or null. */
export function oauthRecord(value) {
  const listed = oauthListed(value);
  const tokens = oauthTokens(value);
  if (!listed || !tokens) return null;
  return { ...listed, ...tokens };
}

/** The generation a renew header names (a positive integer of up to 16 digits), or null. */
export function renewNumber(value) {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,15}$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}
