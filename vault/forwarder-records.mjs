// What the vault's forwarder reads from token records and request heads: the record a
// control header names (one ref, or for kind mcp-header several, one per header), the
// headers kept on either side, the reflected check, the path sent upstream and the
// connection options. Shared by the plain forward, the WebSocket pass-through and the
// renewal of OAuth logins.
import net from "node:net";
import {
  MAX_UNCHECKED_MCP_HEADER_LENGTH,
  MCP_HEADER_KIND,
  OAUTH_KIND,
  OAUTH_PLACEMENT,
  VAULT_TOKEN_PLACEHOLDER,
  basicToken,
  forwardRefs,
} from "../server/features/ssh/vault-token-wire.js";

/**
 * The forward of a stored oauth record: its access token as the one part, and the
 * refresh token (looked for in answers), generation and state beside it.
 */
export function oauthForward({ origin, access, refresh, generation, state }) {
  return {
    kind: OAUTH_KIND,
    origin,
    parts: [{ placement: OAUTH_PLACEMENT, secret: access }],
    oauth: { refresh, generation, state },
  };
}

/**
 * The forward a control header value names: `{ record }` with the record's kind and
 * origin and one part `{ placement, secret }` per ref (for kind oauth see
 * oauthForward), or `{ code }`. One ref is any stored record. Several (comma-separated,
 * at most MAX_FORWARD_REFS, distinct) must all be stored, of kind mcp-header, of one
 * origin and of distinct header names.
 */
export function resolveForward(tokens, headerValue) {
  if (typeof headerValue !== "string" || !headerValue.includes(",")) {
    const record = tokens.get(headerValue);
    if (!record) return { code: "unknown-token" };
    if (record.kind === OAUTH_KIND) return { record: oauthForward(record) };
    const { kind, origin, placement, secret } = record;
    return { record: { kind, origin, parts: [{ placement, secret }] } };
  }
  const refs = forwardRefs(headerValue);
  if (!refs) return { code: "bad-request" };
  const records = refs.map((ref) => tokens.get(ref));
  if (records.some((record) => !record)) return { code: "unknown-token" };
  const [{ origin }] = records;
  const names = new Set();
  for (const { kind, origin: own, placement } of records) {
    if (kind !== MCP_HEADER_KIND || own !== origin || placement.in !== "header")
      return { code: "bad-request" };
    const name = placement.name.toLowerCase();
    if (names.has(name)) return { code: "bad-request" };
    names.add(name);
  }
  const parts = records.map(({ placement, secret }) => ({ placement, secret }));
  return { record: { kind: MCP_HEADER_KIND, origin, parts } };
}

// The header names a Connection header lists, lowercase, from raw header pairs.
export function connectionNames(rawHeaders) {
  const names = new Set();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    if (rawHeaders[i].toLowerCase() !== "connection") continue;
    for (const name of rawHeaders[i + 1].split(",")) {
      const trimmed = name.trim().toLowerCase();
      if (trimmed) names.add(trimmed);
    }
  }
  return names;
}

// The raw header pairs without the dropped names, as a flat [name, value, ...] list.
export function keptHeaders(rawHeaders, dropped) {
  const named = connectionNames(rawHeaders);
  const kept = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i].toLowerCase();
    if (!dropped.has(name) && !named.has(name))
      kept.push(rawHeaders[i], rawHeaders[i + 1]);
  }
  return kept;
}

/**
 * Whether any response header name or value carries a part's secret, also
 * percent-encoded; for a pre-encoded `Basic` value also the password inside it, for an
 * oauth record also its refresh token. An mcp-header secret of at most
 * MAX_UNCHECKED_MCP_HEADER_LENGTH characters is not looked for.
 */
export function reflects(rawHeaders, record) {
  const raw = [];
  for (const { secret, placement } of record.parts) {
    if (
      record.kind === MCP_HEADER_KIND &&
      secret.length <= MAX_UNCHECKED_MCP_HEADER_LENGTH
    )
      continue;
    raw.push(secret);
    const inner = placement.prefix === "Basic " ? basicToken(secret) : null;
    if (inner) raw.push(inner);
  }
  if (record.oauth) raw.push(record.oauth.refresh);
  const forms = raw
    .flatMap((form) => [form, encodeURIComponent(form)])
    .map((form) => form.toLowerCase());
  return rawHeaders.some((field) => {
    const lower = field.toLowerCase();
    return forms.some((form) => lower.includes(form));
  });
}

/**
 * The path sent upstream, or null when the request target is refused: it must be in
 * origin form; for a path placement (a record of one part only) exactly one segment
 * before the query must be `prefix + placeholder`, and the placeholder must not appear
 * anywhere else. A target with a fragment is refused.
 */
export function upstreamPath(target, { parts }) {
  if (typeof target !== "string" || !target.startsWith("/") || target.includes("#"))
    return null;
  const paths = parts.filter(({ placement }) => placement.in === "path");
  if (paths.length === 0) return target;
  if (parts.length !== 1) return null;
  const [{ placement, secret }] = paths;
  if (target.split(VAULT_TOKEN_PLACEHOLDER).length !== 2) return null;
  const query = target.indexOf("?");
  const segments = (query === -1 ? target : target.slice(0, query)).split("/");
  const index = segments.indexOf(placement.prefix + VAULT_TOKEN_PLACEHOLDER);
  if (index === -1) return null;
  segments[index] = placement.prefix + secret;
  return segments.join("/") + (query === -1 ? "" : target.slice(query));
}

/**
 * The request's headers for upstream: `Host`, the kept ones, then each header part's
 * name with its value; a header of the same name the client sent is dropped.
 */
export function placedHeaders(record, host, rawHeaders, dropped) {
  const headers = ["Host", host, ...keptHeaders(rawHeaders, dropped)];
  for (const { placement, secret } of record.parts) {
    if (placement.in !== "header") continue;
    for (let i = headers.length - 2; i >= 2; i -= 2) {
      if (headers[i].toLowerCase() === placement.name) headers.splice(i, 2);
    }
    headers.push(placement.name, placement.prefix + secret);
  }
  return headers;
}

/**
 * The options of a forwarded request to the record's origin: the placed headers, then
 * `Accept-Encoding: identity` and the body's framing as the parser saw it.
 */
export function forwardOptions(record, req, target, dropped) {
  const url = new URL(record.origin);
  const headers = placedHeaders(record, url.host, req.rawHeaders, dropped);
  headers.push("Accept-Encoding", "identity");
  const length = req.headers["content-length"];
  if (length !== undefined) headers.push("Content-Length", length);
  else if (req.headers["transfer-encoding"]) headers.push("Transfer-Encoding", "chunked");
  const { secure, options } = upstreamTarget(url);
  return { secure, options: { ...options, method: req.method, path: target, headers } };
}

/**
 * Where a request to `url` goes, with the TLS rules of every vault request: TLS 1.2 or
 * newer, the certificate checked, and SNI unless the host is an address. No agent, so
 * no connection is shared.
 */
export function upstreamTarget(url) {
  const secure = url.protocol === "https:";
  const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
  return {
    secure,
    options: {
      protocol: url.protocol,
      hostname,
      port: Number(url.port) || (secure ? 443 : 80),
      agent: false,
      ...(secure
        ? {
            minVersion: "TLSv1.2",
            rejectUnauthorized: true,
            ...(net.isIP(hostname) ? {} : { servername: hostname }),
          }
        : {}),
    },
  };
}
