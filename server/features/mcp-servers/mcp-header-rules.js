// Which header values of an MCP server may move into the key vault: the vault's
// forwarder takes records of kind mcp-header (vault-token-wire.js) bound to the
// server's origin and one header name, the whole value without a prefix, and one
// forward names at most MAX_VAULT_HEADERS refs. A server whose headers do not all fit
// keeps all of them as plaintext; this module only decides, it moves nothing.
import {
  MAX_FORWARD_REFS,
  MCP_HEADER_KIND,
  tokenOrigin,
  tokenPlacement,
  validSecret,
} from "../ssh/vault-token-wire.js";

/** The most header values of one server the vault holds (one forward names them all). */
export const MAX_VAULT_HEADERS = MAX_FORWARD_REFS;

/** The origin of an MCP server URL when the vault may bind to it, or null. */
export function headerOrigin(url) {
  try {
    return tokenOrigin(new URL(url).origin);
  } catch {
    return null;
  }
}

/** The binding of one header value of a server at `origin`. */
export function headerBinding(origin, name) {
  return {
    kind: MCP_HEADER_KIND,
    origin,
    placement: { in: "header", name: name.toLowerCase(), prefix: "" },
  };
}

/**
 * Why the headers of a header server stay files, or null when all of them may move:
 * "insecure-url" for a URL that is neither https nor loopback http, "outside-limits"
 * for no header, more than MAX_VAULT_HEADERS, a name the forwarder refuses or that
 * repeats another but for case, or a value it would not send.
 * `headers` is `{ name: value }` with plaintext values.
 */
export function headerFileReason({ url, headers }) {
  if (!headerOrigin(url)) return "insecure-url";
  const entries = Object.entries(headers ?? {});
  if (entries.length < 1 || entries.length > MAX_VAULT_HEADERS) return "outside-limits";
  const names = new Set();
  for (const [name, value] of entries) {
    const placement = tokenPlacement({
      in: "header",
      name: name.toLowerCase(),
      prefix: "",
    });
    if (!placement || names.has(placement.name)) return "outside-limits";
    names.add(placement.name);
    if (!validSecret(placement, value, MCP_HEADER_KIND)) return "outside-limits";
  }
  return null;
}
