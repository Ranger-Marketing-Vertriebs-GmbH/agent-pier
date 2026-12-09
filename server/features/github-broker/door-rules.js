// What the GitHub broker's doors (git-door.js, gh-door.js, mcp-door.js, model-door.js)
// share about a request, its holder and its answer.
import { hasBody } from "./vault-exchange.js";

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

/** Whether a path (without its query) names a `.` or `..` segment, also percent-encoded. */
export function dotSegment(pathPart) {
  return pathPart.split("/").some((segment) => {
    const plain = segment.toLowerCase().replaceAll("%2e", ".");
    return plain === "." || plain === "..";
  });
}

/**
 * Whether the raw rest of a target is free of anything a server could read as another
 * path: fragments, backslashes, empty or dot segments, encoded slashes, and segments
 * that start with `..` or carry a `;` (path parameters, as in `..;/`), also encoded. No
 * upstream API a door serves uses path parameters.
 */
export function plainRest(rest) {
  if (rest.includes("#") || rest.includes("\\")) return false;
  const query = rest.indexOf("?");
  const pathPart = query === -1 ? rest : rest.slice(0, query);
  if (pathPart.includes("//") || /%2f|%5c|;|%3b/i.test(pathPart)) return false;
  if (/(^|\/)(\.|%2e){2}/i.test(pathPart)) return false;
  return !dotSegment(pathPart);
}

/**
 * The places of a door: at most `maxPerHolder` requests of one holder and `maxRequests`
 * in all. `admit(holder, res)` counts a request until `res` is closed and answers null,
 * the refusal code when it has no place, or "gone" when `res` is already closed (the
 * client left while the door waited): it takes no place, and the door stops without an
 * answer. The holder's bound comes first: one holder never shows as door-full.
 */
export function createAdmission({ maxPerHolder, maxRequests }) {
  // holder -> its requests in flight; `total` counts all of them.
  const inFlight = new Map();
  let total = 0;

  function admit(holder, res) {
    // Its close already fired: a place taken now would never be freed.
    if (res.destroyed || res.closed) return "gone";
    const own = inFlight.get(holder) ?? 0;
    if (own >= maxPerHolder) return "holder-busy";
    if (total >= maxRequests) return "door-busy";
    inFlight.set(holder, own + 1);
    total += 1;
    res.once("close", () => {
      total -= 1;
      const left = (inFlight.get(holder) ?? 1) - 1;
      if (left > 0) inFlight.set(holder, left);
      else inFlight.delete(holder);
    });
    return null;
  }

  return { admit };
}

/**
 * Writes a JSON refusal once nothing was sent yet (an answer already begun is cut); a
 * body left unread closes the connection.
 */
export function writeRefusal(req, res, { status, body }) {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    ...(status === 429 ? { "retry-after": "2" } : {}),
    ...(hasBody(req) ? { connection: "close" } : {}),
  });
  res.end(body);
}

/** A vault failure code for a log line: only the vault's own short codes are named. */
export const logCode = (code) => (/^[a-z][a-z-]{0,31}$/.test(code) ? code : "other");
