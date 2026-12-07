// The git door of the GitHub broker. A session's git reaches GitHub hosts through the
// broker as its HTTPS proxy (`http.https://<host>/.proxy`), proving its holder with the
// access token as the proxy password. A CONNECT to port 443 of a host the token is
// granted is answered 200; the door then ends TLS with a leaf of the broker CA for that
// host (HTTP/1.1 only) and sends each request through the vault forwarder with the
// record of the host's origin, so git never sees the token. The route is decided
// before any TLS, so a leaf is made only for a granted host.
//
// A rejected token must not break what works without one: when GitHub answers 401 to a
// request that carried the token, the connection is marked rejected; a request without
// a body is repeated without the token, and while the mark stands every request goes
// to GitHub from the server itself (the forwarder always adds the token), without any
// credential of the client. A 401 to a request with a body is passed on.
import http from "node:http";
import tls from "node:tls";
import { forwardedMethods, holderKind } from "./door-rules.js";
import {
  directExchange,
  forwardExchange,
  hasBody,
  plainAnswer,
  relayResponse,
  vaultAnswer,
} from "./vault-exchange.js";

const REALM = 'Basic realm="AgentPier GitHub broker"';
// A tunnel with no traffic for this long is closed (the vault bounds a waiting answer
// to 120 s).
const IDLE_MS = 300_000;
// From the 200 to the TLS handshake done; from the 200, or from the first byte of a
// later request, to that request's head complete; how long a kept-alive
// tunnel waits for its next request (as the gh and MCP doors: longer than the 90 s Go
// and curl keep an idle connection for reuse); open tunnels per holder. No bound on a
// body or an answer: packs take long, and the vault bounds them.
export const gitDoorLimits = Object.freeze({
  handshakeMs: 10_000,
  headMs: 10_000,
  keepAliveMs: 120_000,
  maxTunnels: 32,
});
const reasons = {
  400: "Bad Request",
  403: "Forbidden",
  407: "Proxy Authentication Required",
  503: "Service Unavailable",
};

// The access token of `Proxy-Authorization: Basic base64(<user>:<token>)`, or null.
function proxyToken(header) {
  const match = /^basic\s+([A-Za-z0-9+/]+={0,2})$/i.exec(String(header ?? "").trim());
  if (!match) return null;
  const text = Buffer.from(match[1], "base64").toString("utf8");
  const colon = text.indexOf(":");
  return colon === -1 || colon === text.length - 1 ? null : text.slice(colon + 1);
}

// Answers a CONNECT on its raw socket and closes it.
function refuse(socket, status, headers = [], text = "") {
  const body = text ? `${text}\n` : "";
  const lines = [
    `HTTP/1.1 ${status} ${reasons[status]}`,
    ...headers,
    ...(body ? ["Content-Type: text/plain; charset=utf-8"] : []),
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Connection: close",
  ];
  if (socket.writable) socket.end(`${lines.join("\r\n")}\r\n\r\n${body}`);
  else socket.destroy();
}

// The host a Host header or TLS server name names, lowercase, port 443 allowed.
function namedHost(value) {
  if (typeof value !== "string") return null;
  const host = value.toLowerCase();
  return host.endsWith(":443") ? host.slice(0, -4) : host;
}

export function createGitDoor({
  routes,
  ca,
  forwarderSocket,
  directRequest,
  log,
  limits = gitDoorLimits,
}) {
  const { handshakeMs, headMs, keepAliveMs, maxTunnels } = {
    ...gitDoorLimits,
    ...limits,
  };
  // The TLS socket of each tunnel → { token, host }.
  const tunnels = new WeakMap();
  // Open tunnels per holder.
  const open = new Map();
  const warn = (line) => {
    try {
      log?.warn?.(line);
    } catch {
      // A log that fails never fails a request.
    }
  };

  // Node bounds each head (headMs from the tunnel's start or a later request's first
  // byte) and the wait for a kept-alive tunnel's next request; never a whole request.
  const server = http.createServer(
    {
      headersTimeout: headMs,
      requestTimeout: 0,
      keepAliveTimeout: keepAliveMs,
      connectionsCheckingInterval: Math.min(1000, headMs),
    },
    (req, res) => {
      handle(req, res).catch(() => plainAnswer(res, 502, "The GitHub broker failed."));
    },
  );
  server.timeout = IDLE_MS;
  // The tunnels reach this server without a listen; Node checks the head deadline of
  // its connections only once it is "listening": it hooks its connection tracking
  // (headersTimeout) to that event. Relies on Node's internals; the git door's slow-head
  // tests fail if a Node release moves that hook.
  server.emit("listening");

  async function handle(req, res) {
    req.on("error", () => {});
    res.on("error", () => {});
    const tunnel = tunnels.get(req.socket);
    if (!tunnel) return plainAnswer(res, 421, "Misdirected request.", { close: true });
    const { token, host } = tunnel;
    // A body the answer leaves unread must not hold up the tunnel.
    const close = hasBody(req);
    // Every request is checked against the CONNECT target again.
    const sni = req.socket.servername;
    if (namedHost(req.headers.host) !== host || (sni && namedHost(sni) !== host))
      return plainAnswer(res, 421, "This connection serves another host.", {
        close: true,
      });
    if (!forwardedMethods.has(req.method) || !req.url.startsWith("/"))
      return plainAnswer(res, 405, "Not allowed through the GitHub broker.", {
        close: true,
      });
    const route = routes.route(token, host);
    if (!route || (route.mode !== "vault" && route.mode !== "anonymous"))
      return plainAnswer(res, 403, "This host is not granted.", { close: true });
    const anonymous = () =>
      directExchange({ origin: route.origin, req, res, request: directRequest });
    if (route.mode === "anonymous") return anonymous();

    const kind = holderKind(route.holder);
    const { status, vaultError, response } = await forwardExchange({
      socket: forwarderSocket,
      ref: route.ref,
      req,
      res: null,
    });
    if (!response) {
      warn(`GitHub broker: the key vault did not answer a git request for ${host}.`);
      return plainAnswer(res, 502, "The key vault is not reachable.", { close });
    }
    if (vaultError) {
      response.resume();
      warn(
        `GitHub broker: a git request of a ${kind} for ${host} failed in the key vault (${vaultError}).`,
      );
      const answer = vaultAnswer(vaultError);
      return plainAnswer(res, answer.status, answer.text, { close });
    }
    if (status !== 401) return relayResponse(response, res);
    routes.markRejected(route.credentialId);
    const repeat = !hasBody(req);
    warn(
      `GitHub broker: ${host} answered 401 to the token of a ${kind}'s connection; its git requests go on without it.`,
    );
    if (!repeat) return relayResponse(response, res, { close: true });
    response.destroy();
    return anonymous();
  }

  function connect(req, socket, head) {
    socket.on("error", () => {});
    const token = proxyToken(req.headers["proxy-authorization"]);
    const holder = token ? routes.granted(token)?.holder : undefined;
    if (holder === undefined)
      return refuse(socket, 407, [`Proxy-Authenticate: ${REALM}`]);
    const target = /^([^:/@\s]+):(\d+)$/.exec(req.url ?? "");
    if (!target) return refuse(socket, 400);
    const host = target[1].toLowerCase();
    if (target[2] !== "443") return refuse(socket, 403);
    const route = routes.route(token, host);
    // A host whose token is a file gets no proxy configuration: refused like any other.
    if (!route || (route.mode !== "vault" && route.mode !== "anonymous"))
      return refuse(socket, 403);
    let secureContext;
    try {
      secureContext = ca.contextFor(host);
    } catch {
      return refuse(socket, 403);
    }
    const count = open.get(holder) ?? 0;
    if (count >= maxTunnels)
      return refuse(socket, 503, [], "Too many open git connections; try again shortly.");
    open.set(holder, count + 1);
    socket.once("close", () => {
      const left = open.get(holder) - 1;
      if (left > 0) open.set(holder, left);
      else open.delete(holder);
    });
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head?.length) socket.unshift(head);
    const secure = new tls.TLSSocket(socket, {
      isServer: true,
      secureContext,
      ALPNProtocols: ["http/1.1"],
    });
    secure.on("error", () => secure.destroy());
    tunnels.set(secure, { token, host });
    const handshake = setTimeout(() => socket.destroy(), handshakeMs);
    secure.once("secure", () => clearTimeout(handshake));
    secure.once("close", () => {
      clearTimeout(handshake);
      socket.destroy();
    });
    server.emit("connection", secure);
  }

  // Stops the head checks of the tunnels' server; the broker's close ends the tunnels.
  function close() {
    server.close(() => {});
  }

  return { connect, close };
}
