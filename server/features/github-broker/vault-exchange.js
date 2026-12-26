// One client request of a broker door, streamed in both directions: through the vault's
// forwarder socket with the control header naming a token record (the vault adds the
// token), or by the server itself to GitHub without any credential of the client. The
// client's Authorization, Proxy-* and Host headers and the hop-by-hop headers never
// travel on. A client that goes away ends the request on the other side; a side that
// cuts the answer after its head ends the client's connection. Nothing here names a
// token, a ref or a request target in an error or an answer.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {
  accessForSocket,
  forwardAccessProblem,
  sendWithAccess,
} from "../ssh/vault-access.js";
import { keyedControlValue } from "../ssh/vault-access-wire.js";
import { ssh as sshText } from "../../lib/i18n/en/ssh.js";
import { VAULT_ERROR_HEADER, VAULT_TOKEN_HEADER } from "../ssh/vault-token-wire.js";

const errorHeader = VAULT_ERROR_HEADER.toLowerCase();
const hopByHop = new Set([
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
// Request headers that never travel on; the framing is set again from the request.
const droppedRequest = new Set([
  ...hopByHop,
  "host",
  "expect",
  "content-length",
  "authorization",
  "cookie",
  VAULT_TOKEN_HEADER.toLowerCase(),
  errorHeader,
]);
const droppedResponse = new Set([...hopByHop, errorHeader]);

const answers = {
  busy: [503, "The key vault is busy; try again shortly."],
  "unknown-token": [401, "The key vault holds no token for this GitHub connection."],
  timeout: [504, "The request through the key vault took too long."],
  "too-large": [413, "The request is too large for the key vault."],
  "bad-request": [400, "The key vault refused the request."],
  unreachable: [502, "GitHub could not be reached through the key vault."],
  tls: [502, "The key vault could not verify GitHub's certificate."],
  reflected: [502, "GitHub's answer was withheld: it repeated the token."],
  // After the one re-probe: the vault refuses this installation's access key.
  "access-denied": [503, sshText.vaultAccessDenied],
};
const otherFailure = [502, "The key vault could not forward the request."];

/** The answer a door gives for a failure code of the vault: `{ status, text }`. */
export function vaultAnswer(code) {
  const [status, text] = Object.hasOwn(answers, code) ? answers[code] : otherFailure;
  return { status, text };
}

/** Answers `status` with one line of plain text, once nothing was sent yet. */
export function plainAnswer(res, status, text, { close = false } = {}) {
  if (res.headersSent) return void res.destroy();
  const body = `${text}\n`;
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    ...(close ? { Connection: "close" } : {}),
  });
  res.end(body);
}

// The header names a Connection header lists, lowercase.
function connectionNames(value) {
  const names = new Set();
  for (const name of String(value ?? "").split(",")) {
    const trimmed = name.trim().toLowerCase();
    if (trimmed) names.add(trimmed);
  }
  return names;
}

function keptHeaders(headers, dropped, { keepAuthorization = false } = {}) {
  const named = connectionNames(headers.connection);
  const kept = {};
  for (const [name, value] of Object.entries(headers)) {
    const own = keepAuthorization && name === "authorization";
    if (!own && (dropped.has(name) || named.has(name) || name.startsWith("proxy-")))
      continue;
    kept[name] = value;
  }
  return kept;
}

/** Whether a request carries a body. */
export function hasBody(req) {
  const length = req.headers["content-length"];
  if (length !== undefined) return Number(length) > 0;
  return req.headers["transfer-encoding"] !== undefined;
}

// The client's headers for the other side, with the body's framing set again.
function outgoingHeaders(req, extra) {
  const headers = keptHeaders(req.headers, droppedRequest, extra);
  if (req.headers["content-length"] !== undefined)
    headers["content-length"] = req.headers["content-length"];
  else if (req.headers["transfer-encoding"] !== undefined)
    headers["transfer-encoding"] = "chunked";
  return headers;
}

// Streams the request body to `upstream` with back pressure; a request without a body
// (or one already read) just ends it. The client going away ends `upstream`.
function sendBody(req, res, upstream) {
  const cancel = () => upstream.destroy();
  res?.once("close", () => {
    if (!res.writableFinished) cancel();
  });
  req.socket?.once("close", cancel);
  upstream.once("close", () => req.socket?.off("close", cancel));
  if (!hasBody(req) || req.readableEnded) {
    req.resume();
    return upstream.end();
  }
  req.pipe(upstream);
}

/**
 * Streams `response` to the client's `res` with back pressure and resolves when the
 * client's answer ended. An answer cut short ends the client's connection.
 */
export function relayResponse(response, res, { close = false } = {}) {
  return new Promise((resolve) => {
    res.once("close", () => {
      if (!res.writableFinished) response.destroy();
      resolve();
    });
    if (res.destroyed) return response.destroy();
    response.on("error", () => {});
    response.once("close", () => {
      if (!response.complete) res.destroy();
    });
    res.writeHead(response.statusCode, {
      ...keptHeaders(response.headers, droppedResponse),
      ...(close ? { connection: "close" } : {}),
    });
    response.pipe(res);
  });
}

// Resolves the answer's head, null when the other side failed, or "timeout" when the
// head did not arrive within `headMs` of the request being fully sent. `idleMs` ends an
// upstream without traffic.
function exchange(request, options, { req, res, headMs = 0, idleMs = 0 }) {
  return new Promise((resolve) => {
    let headed = false;
    let timer = null;
    const settle = (response) => {
      clearTimeout(timer);
      if (headed) return response?.destroy?.();
      headed = true;
      resolve(response);
    };
    let upstream;
    try {
      upstream = request(options);
    } catch {
      return settle(null);
    }
    upstream.on("error", () => settle(null));
    upstream.on("response", settle);
    // The deadline starts once the request is fully sent: an upload takes its time.
    if (headMs)
      upstream.once("finish", () => {
        if (headed) return;
        timer = setTimeout(() => {
          settle("timeout");
          upstream.destroy();
        }, headMs);
      });
    if (idleMs) upstream.setTimeout(idleMs, () => upstream.destroy());
    sendBody(req, res, upstream);
  });
}

/**
 * Bounds of a request the server sends itself (directExchange): the answer's head within
 * `headMs` of the request being fully sent (else 504), and `idleMs` without traffic
 * ends the upstream. No bound on a body's total time.
 */
export const directLimits = Object.freeze({ headMs: 30_000, idleMs: 300_000 });

/**
 * Bounds of the connect to the vault's forwarder socket. A Unix socket refuses a connect
 * while its accept queue is full (128 places on macOS, whatever the listener asks for),
 * and a burst of requests fills it before the vault's loop accepts: a refused connect is
 * tried again after `firstDelayMs`, doubling up to `maxDelayMs`, for `waitMs` in all.
 * Nothing of the request was sent by then. A socket nobody listens on is refused as
 * well, so a stopped vault answers after `waitMs`; a socket that is gone answers at once.
 */
export const forwarderConnectLimits = Object.freeze({
  waitMs: 3000,
  firstDelayMs: 5,
  maxDelayMs: 200,
});

// Resolves a connection to the forwarder `socketPath`, or null when it cannot be had or
// the client went away meanwhile.
function connectForwarder(socketPath, req, limits) {
  const { waitMs, firstDelayMs, maxDelayMs } = { ...forwarderConnectLimits, ...limits };
  return new Promise((resolve) => {
    const deadline = Date.now() + waitMs;
    let delay = firstDelayMs;
    let timer = null;
    let connection = null;
    const settle = (value) => {
      clearTimeout(timer);
      req.socket?.off("close", gone);
      resolve(value);
    };
    const gone = () => {
      connection?.destroy();
      settle(null);
    };
    if (req.socket?.destroyed) return resolve(null);
    req.socket?.once("close", gone);
    const attempt = () => {
      connection = net.connect(socketPath);
      const failed = (error) => {
        const wait = delay;
        if (error?.code !== "ECONNREFUSED" || Date.now() + wait > deadline)
          return settle(null);
        delay = Math.min(delay * 2, maxDelayMs);
        timer = setTimeout(attempt, wait);
      };
      connection.once("error", failed);
      connection.once("connect", () => {
        connection.off("error", failed);
        // The request listens from its next step on; an error before that ends nothing.
        connection.on("error", () => {});
        settle(connection);
      });
    };
    attempt();
  });
}

/**
 * Sends `req` through the forwarder `socket` with the token record `ref` and streams
 * the answer to `res`; resolves `{ status, vaultError }` once the exchange ended
 * (`status` null: the vault did not answer). With `res: null` it resolves at the
 * answer's head with `{ status, vaultError, response }` and the caller relays or
 * discards `response`. The control header carries the vault's access key when the vault
 * requires it (`access`, by default the socket's: vault-access.js); a request without a
 * body is sent once more after an access denial, one with a body never is. A connect the
 * socket refuses is tried again within `connectLimits` (forwarderConnectLimits).
 */
export async function forwardExchange({
  socket,
  ref,
  req,
  res,
  path = req.url,
  access = accessForSocket(socket),
  connectLimits,
}) {
  const send = async (key) => {
    const connection = await connectForwarder(socket, req, connectLimits);
    if (!connection) return null;
    return exchange(
      http.request,
      {
        // Without an agent the request takes this connection as it is.
        createConnection: () => connection,
        method: req.method,
        path,
        headers: {
          ...outgoingHeaders(req),
          [VAULT_TOKEN_HEADER]: key ? keyedControlValue(key, [ref]) : ref,
        },
      },
      { req, res },
    );
  };
  const head = await sendWithAccess(access, send, {
    problem: (answer, keyed) =>
      Boolean(answer) && forwardAccessProblem(answer.headers[errorHeader], keyed),
    replayable: !hasBody(req),
    discard: (answer) => answer.resume(),
  });
  if (!head) {
    if (res)
      plainAnswer(res, 502, "The key vault is not reachable.", { close: hasBody(req) });
    return { status: null, vaultError: null, ...(res ? {} : { response: null }) };
  }
  const failure = head.headers[errorHeader];
  const vaultError = failure === undefined ? null : String(failure);
  const status = head.statusCode;
  if (!res) return { status, vaultError, response: head };
  if (vaultError) {
    head.resume();
    const answer = vaultAnswer(vaultError);
    plainAnswer(res, answer.status, answer.text, { close: hasBody(req) });
  } else await relayResponse(head, res);
  return { status, vaultError };
}

/**
 * Sends `req` to `origin` from the server itself, without the client's Authorization
 * and Cookie (only its Authorization with `keepAuthorization`), and streams the answer
 * to `res`; resolves `{ status }` once the exchange ended (`status` null: the origin was
 * not reached or did not answer within `limits.headMs`, answered 502 or 504).
 */
export async function directExchange({
  origin,
  req,
  res,
  path = req.url,
  keepAuthorization = false,
  request = https.request,
  limits = directLimits,
}) {
  const url = new URL(origin);
  const options = {
    hostname: url.hostname,
    port: Number(url.port) || 443,
    method: req.method,
    path,
    headers: { ...outgoingHeaders(req, { keepAuthorization }), host: url.host },
    agent: false,
  };
  const response = await exchange(request, options, {
    req,
    res,
    ...directLimits,
    ...limits,
  });
  if (response === "timeout") {
    plainAnswer(res, 504, "GitHub did not answer in time.", { close: hasBody(req) });
    return { status: null };
  }
  if (!response) {
    plainAnswer(res, 502, "GitHub could not be reached.", { close: hasBody(req) });
    return { status: null };
  }
  await relayResponse(response, res);
  return { status: response.statusCode };
}
