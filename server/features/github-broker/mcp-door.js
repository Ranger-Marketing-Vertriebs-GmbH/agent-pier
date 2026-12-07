// The MCP door of the GitHub broker: plain HTTP on the broker's loopback listener. The
// agents' github-mcp-server runs with `GITHUB_HOST=http://127.0.0.1:<port>` and its
// holder's access token as `GITHUB_PERSONAL_ACCESS_TOKEN`, so it takes the door for a
// GitHub Enterprise Server and sends `/api/v3/…`, `/api/graphql` and `/api/uploads/…`
// with `Authorization: Bearer <access token>`.
//
// - Only the tokens of `mcp:<credentialId>:<level>` holders are accepted (else 401,
//   nothing sent); such a holder has exactly one granted connection (else 403).
// - The path is mapped to the connection's API or uploads origin (mcpTarget; any other
//   path 404) and sent through the vault forwarder with the record of that origin.
//   GitHub's own 401 is passed on and marks nothing; a rejected mark of the git door
//   does not apply here.
// - A connection whose token is a file is not used through the door (403): its MCP
//   server gets the token itself. A connection without a usable record answers 502.
import { forwardExchange, hasBody, plainAnswer } from "./vault-exchange.js";

/**
 * Bounds of the MCP door on the broker's listener: a request head complete within
 * `headMs`, `idleMs` without traffic closes a connection, open connections per holder;
 * a kept-alive connection waits `keepAliveMs` for its next request (longer than the 90 s
 * a Go HTTP client keeps an idle connection for reuse, so a reused connection is not
 * closed under it). The
 * listener as a whole (every door, any caller) takes `maxListenerConnections`.
 */
export const mcpDoorLimits = Object.freeze({
  maxConnections: 32,
  headMs: 10_000,
  idleMs: 300_000,
  keepAliveMs: 120_000,
  maxListenerConnections: 512,
});

const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);

// The access token of `Authorization: Bearer <t>` (or `token <t>`), or null.
function accessTokenOf(header) {
  const match = /^(?:bearer|token)\s+(\S+)$/i.exec(String(header ?? "").trim());
  return match ? match[1] : null;
}

// Whether a path (without its query) names a `.` or `..` segment, also percent-encoded.
function dotSegment(pathPart) {
  return pathPart.split("/").some((segment) => {
    const plain = segment.toLowerCase().replaceAll("%2e", ".");
    return plain === "." || plain === "..";
  });
}

/**
 * The origin and path a GHES-shaped request target `url` of the MCP server maps to for
 * a connection to `host`, or null for any other target. github.com and ghe.com tenants
 * have their API and uploads on own hosts; a GitHub Enterprise Server keeps the path.
 */
export function mcpTarget(host, url) {
  if (typeof url !== "string" || !url.startsWith("/") || url.startsWith("//"))
    return null;
  if (url.includes("#") || url.includes("\\")) return null;
  const query = url.indexOf("?");
  const pathPart = query === -1 ? url : url.slice(0, query);
  if (pathPart.includes("//") || dotSegment(pathPart)) return null;
  let kind;
  let rest;
  if (url.startsWith("/api/v3/")) [kind, rest] = ["api", url.slice("/api/v3".length)];
  else if (pathPart === "/api/graphql")
    [kind, rest] = ["api", `/graphql${url.slice(pathPart.length)}`];
  else if (url.startsWith("/api/uploads/"))
    [kind, rest] = ["uploads", url.slice("/api/uploads".length)];
  else return null;
  let connection;
  try {
    connection = new URL(host);
  } catch {
    return null;
  }
  const { hostname } = connection;
  const tenant = hostname.endsWith(".ghe.com") && hostname.split(".").length === 3;
  if (hostname === "github.com" || tenant)
    return { origin: `https://${kind}.${connection.host}`, path: rest };
  return { origin: connection.origin, path: url };
}

/**
 * The request handler of the MCP door. `maxConnections` bounds each holder's open
 * connections (503 beyond); the listener sets the head and idle bounds.
 */
export function createMcpDoor({
  routes,
  forwarderSocket,
  log,
  maxConnections = mcpDoorLimits.maxConnections,
}) {
  // holder -> the sockets that carried one of its requests and are still open.
  const open = new Map();
  const warn = (line) => {
    try {
      log?.warn?.(line);
    } catch {
      // A log that fails never fails a request.
    }
  };

  // Counts `socket` for `holder` once; false when the holder has no place left.
  function admit(holder, socket) {
    let sockets = open.get(holder);
    if (sockets?.has(socket)) return true;
    if (socket.destroyed || (sockets?.size ?? 0) >= maxConnections) return false;
    if (!sockets) open.set(holder, (sockets = new Set()));
    sockets.add(socket);
    socket.once("close", () => {
      sockets.delete(socket);
      if (!sockets.size && open.get(holder) === sockets) open.delete(holder);
    });
    return true;
  }

  async function handle(req, res) {
    req.on("error", () => {});
    res.on("error", () => {});
    // A body the answer leaves unread must not hold up the connection.
    const close = hasBody(req);
    if (!methods.has(req.method))
      return plainAnswer(res, 405, "Not allowed through the GitHub broker.", { close });
    const token = accessTokenOf(req.headers.authorization);
    const found = token ? routes.granted(token) : null;
    if (!found || !String(found.holder).startsWith("mcp:"))
      return plainAnswer(res, 401, "A valid access token is needed.", { close });
    const hosts = Object.keys(found.grants?.hosts ?? {});
    if (hosts.length !== 1)
      return plainAnswer(res, 403, "This access token does not name one connection.", {
        close,
      });
    if (!admit(found.holder, req.socket))
      return plainAnswer(res, 503, "Too many open MCP connections; try again shortly.", {
        close: true,
      });
    // The grant's key is the connection's hostname; the route names its real origin.
    const target = mcpTarget(`https://${hosts[0]}`, req.url);
    if (!target) return plainAnswer(res, 404, "Not found.", { close });
    const host = new URL(target.origin).hostname;
    // The MCP server passes GitHub's 401 on: a rejected mark does not apply here.
    const route = routes.route(token, host, { mark: false });
    if (route?.mode === "own")
      return plainAnswer(res, 403, "This connection is not used through the broker.", {
        close,
      });
    if (route?.mode !== "vault")
      return plainAnswer(res, 502, "This GitHub connection cannot be used.", { close });
    const { status, vaultError } = await forwardExchange({
      socket: forwarderSocket,
      ref: route.ref,
      req,
      res,
      path: target.path,
    });
    if (status === null)
      warn(`GitHub broker: the key vault did not answer an MCP request for ${host}.`);
    else if (vaultError)
      warn(
        `GitHub broker: an MCP request for ${host} failed in the key vault (${vaultError}).`,
      );
  }

  return (req, res) => {
    handle(req, res).catch(() => plainAnswer(res, 502, "The GitHub broker failed."));
  };
}
