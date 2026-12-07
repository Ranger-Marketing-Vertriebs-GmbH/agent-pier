// What the GitHub broker's doors (git-door.js, gh-door.js, mcp-door.js) share about a
// request and its holder.

/** The methods the vault forwards; the doors refuse others on every path. */
export const forwardedMethods = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

/** The kind of a holder (`session`, `agent`, `mcp`, `server`), for log lines. */
export const holderKind = (holder) => String(holder).split(":")[0];

/** The access token of `Authorization: token <t>` or `Bearer <t>`, or null. */
export function accessTokenOf(header) {
  const match = /^(?:token|bearer)\s+(\S+)$/i.exec(String(header ?? "").trim());
  return match ? match[1] : null;
}
