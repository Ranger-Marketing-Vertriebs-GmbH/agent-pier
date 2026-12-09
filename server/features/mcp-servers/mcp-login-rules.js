import {
  oauthBinding,
  oauthTokens,
  tokenEndpoint,
  validRef,
} from "../ssh/vault-token-wire.js";

// What a record of the MCP login file (mcp-oauth-agentpier.js, McpOAuthVault) means
// for the key vault: the ref of a login the vault holds (the record is then a marker
// without tokens), the binding and token pair a vault record of kind `oauth` is made
// of, and why a login stays a file. The checks are the vault's wire rules
// (vault-token-wire.js), so a login that passes here is one the vault accepts.

/** Without `expires_in` (or with null) an access token counts as valid for one hour. */
export const DEFAULT_LIFETIME_MS = 3_600_000;

/**
 * The ref of the vault record a marker points at, or null (tokens in the file). Tokens
 * win: a record with tokens is a file login even when it also names a vault record.
 */
export function loginRef(record) {
  if (record?.tokens) return null;
  const ref = record?.vault?.ref;
  return validRef(ref) ? ref : null;
}

/**
 * The ref a file login still names beside its tokens, or null: a record an older
 * AgentPier kept through a new login after a downgrade. Nothing holds it any more; the
 * start's reconciliation removes it, as no marker names it.
 */
export function staleLoginRef(record) {
  const ref = record?.tokens ? record.vault?.ref : null;
  return validRef(ref) ? ref : null;
}

/** The origin of an https URL or a loopback http URL, or null. */
export function loginOrigin(value) {
  if (typeof value !== "string") return null;
  try {
    const { origin } = new URL(value);
    return tokenEndpoint(`${origin}/`) ? origin : null;
  } catch {
    return null;
  }
}

/** `{ origin, tokenEndpoint, clientId, resource?, scope? }` of a login, or null. */
export function loginBinding(record) {
  const origin = loginOrigin(record?.url);
  const grant = record?.grant;
  if (!origin || !grant || typeof grant !== "object") return null;
  const scope = record.tokens?.scope;
  return oauthBinding({
    origin,
    tokenEndpoint: grant.tokenEndpoint,
    clientId: record.client?.info?.client_id,
    ...(grant.resource !== undefined && { resource: grant.resource }),
    ...(scope !== undefined && { scope }),
  });
}

/** `{ access, refresh, expiresAt }` of a login with a refresh token, or null. */
export function loginTokens(record, now = Date.now()) {
  const tokens = record?.tokens;
  if (!tokens || typeof tokens !== "object") return null;
  const lifetime = Number(tokens.expires_in);
  const obtainedAt = Number.isFinite(record.obtainedAt) ? record.obtainedAt : now;
  const expiresAt =
    tokens.expires_in != null && Number.isFinite(lifetime)
      ? Math.round(obtainedAt + lifetime * 1000)
      : now + DEFAULT_LIFETIME_MS;
  return oauthTokens({
    access: tokens.access_token,
    refresh: tokens.refresh_token,
    expiresAt,
  });
}

/**
 * Why a login stays a file, or null when the vault can hold it: "insecure-url" (the
 * server URL or the token endpoint is neither https nor loopback http),
 * "endpoint-unknown" (no token request recorded yet), "confidential-client" (the
 * registration carries a secret), "no-refresh" (nothing to renew with) or
 * "outside-limits" (the wire rules refuse the binding or the tokens).
 */
export function loginFileReason(record, now = Date.now()) {
  const endpoint = record?.grant?.tokenEndpoint;
  if (!loginOrigin(record?.url) || (endpoint != null && !loginOrigin(endpoint)))
    return "insecure-url";
  if (typeof endpoint !== "string") return "endpoint-unknown";
  if (record.client?.info?.client_secret !== undefined) return "confidential-client";
  if (!record.tokens?.refresh_token) return "no-refresh";
  if (!loginBinding(record) || !loginTokens(record, now)) return "outside-limits";
  return null;
}

/** `{ oauthExpiresAt }` for an expiry within the date range, else nothing. */
export function expiryField(at) {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? {} : { oauthExpiresAt: date.toISOString() };
}
