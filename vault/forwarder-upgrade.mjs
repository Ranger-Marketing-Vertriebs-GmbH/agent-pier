// WebSocket pass-through of the vault's forwarder. An upgrade that names a token record
// whose kind has an upgrade budget is opened by the vault itself to the record's
// origin, with the secret placed into the handshake: the only place it is added. On a
// valid 101 both sockets are piped byte for byte; the vault parses no frame and sends
// none, so a bound or either side going away ends both sockets without a close frame.
// Any other answer passes on with at most maxAnswerBytes of its body. Refusals before
// the 101 look like every forwarder refusal; nothing reaches the audit log, and log
// lines carry a code and a ref only.
import { createHash } from "node:crypto";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import {
  VAULT_ERRORS,
  VAULT_ERROR_HEADER,
  VAULT_TOKEN_HEADER,
} from "../server/features/ssh/vault-token-wire.js";

// The bounds of a kind's WebSockets, under `limits.kinds[kind].upgrade`.
export const upgradeLimits = Object.freeze({
  maxUpgrades: 16,
  connectMs: 10_000,
  // From the sent head to the answer's head.
  headMs: 10_000,
  // Without a byte in either direction.
  idleMs: 60_000,
  socketMs: 2_100_000,
  // Per direction.
  maxBytes: 134_217_728,
  maxAnswerBytes: 65_536,
});

const controlHeader = VAULT_TOKEN_HEADER.toLowerCase();
const errorHeader = VAULT_ERROR_HEADER.toLowerCase();
const keyPattern = /^[A-Za-z0-9+/]{22}==$/;
const guid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const reason = (status) => http.STATUS_CODES[status] ?? "Unknown";

function headText(status, headers) {
  let text = `HTTP/1.1 ${status} ${reason(status)}\r\n`;
  for (let i = 0; i < headers.length; i += 2)
    text += `${headers[i]}: ${headers[i + 1]}\r\n`;
  return `${text}\r\n`;
}

/**
 * The forwarder's `upgrade` listener. The helpers are the forwarder's own: `note(code,
 * ref)` logs, `keptHeaders(rawHeaders, dropped)` filters headers with the dropped sets
 * of a request and of an answer, `reflects(fields, record)` finds the secret in answer
 * headers, `upstreamPath(target, record)` places a path secret or refuses the target.
 * Heads are written as latin1, so header bytes pass unchanged.
 */
export function createUpgradeHandler({
  tokens,
  limits,
  note,
  keptHeaders,
  droppedRequest,
  droppedResponse,
  reflects,
  upstreamPath,
}) {
  // Open WebSockets per kind.
  const active = new Map();

  function refuse(socket, code, ref) {
    note(code, ref);
    const text = headText(VAULT_ERRORS[code], [
      VAULT_ERROR_HEADER,
      code,
      "Content-Length",
      "0",
      "Connection",
      "close",
    ]);
    // What the client still sends is read and dropped.
    socket.resume();
    if (socket.writable) socket.end(text, "latin1", () => socket.destroy());
    else socket.destroy();
  }

  function budgetOf(record) {
    const own = Object.hasOwn(limits.kinds ?? {}, record.kind)
      ? limits.kinds[record.kind]
      : null;
    const bounds = own?.upgrade;
    return bounds && typeof bounds === "object" ? bounds : null;
  }

  function accepted(req) {
    const { headers } = req;
    return (
      req.method === "GET" &&
      typeof headers.upgrade === "string" &&
      headers.upgrade.toLowerCase() === "websocket" &&
      headers["sec-websocket-version"] === "13" &&
      typeof headers["sec-websocket-key"] === "string" &&
      keyPattern.test(headers["sec-websocket-key"])
    );
  }

  function upstreamOptions(record, req, target) {
    const url = new URL(record.origin);
    const secure = url.protocol === "https:";
    const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
    const headers = ["Host", url.host, ...keptHeaders(req.rawHeaders, droppedRequest)];
    headers.push("Connection", "Upgrade", "Upgrade", "websocket");
    const { placement } = record;
    if (placement.in === "header") {
      for (let i = headers.length - 2; i >= 2; i -= 2) {
        if (headers[i].toLowerCase() === placement.name) headers.splice(i, 2);
      }
      headers.push(placement.name, placement.prefix + record.secret);
    }
    return {
      secure,
      options: {
        protocol: url.protocol,
        hostname,
        port: Number(url.port) || (secure ? 443 : 80),
        method: "GET",
        path: target,
        headers,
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

  function open(req, socket, head) {
    socket.pause();
    const ref = req.headers[controlHeader];
    if (ref === undefined || !accepted(req)) return refuse(socket, "bad-request", ref);
    const record = tokens.get(ref);
    if (!record) return refuse(socket, "unknown-token", ref);
    const target = upstreamPath(req.url, record);
    const bounds = budgetOf(record);
    if (target === null || !bounds) return refuse(socket, "bad-request", ref);
    const running = active.get(record.kind) ?? 0;
    if (running >= bounds.maxUpgrades) return refuse(socket, "busy", ref);
    active.set(record.kind, running + 1);
    relay({ req, socket, head, ref, record, target, bounds });
  }

  function relay({ req, socket, head, ref, record, target, bounds }) {
    const expected = createHash("sha1")
      .update(req.headers["sec-websocket-key"] + guid)
      .digest("base64");
    let upstream = null;
    let done = false;
    let answered = false;
    let connected = false;
    let secured = false;
    let headTimer = null;
    let idleTimer = null;
    const totalTimer = setTimeout(() => fail("timeout"), bounds.socketMs);
    const connectTimer = setTimeout(() => fail("timeout"), bounds.connectMs);
    const touch = () => idleTimer?.refresh();

    // The one way a WebSocket ends, whatever ended it: the budget is released once and
    // the upstream side is gone.
    function end() {
      if (done) return;
      done = true;
      // Nothing is held any more: a refusal reads on, so the client can read it.
      socket.removeListener("data", onEarly);
      active.set(record.kind, active.get(record.kind) - 1);
      clearTimeout(totalTimer);
      clearTimeout(connectTimer);
      clearTimeout(headTimer);
      clearTimeout(idleTimer);
      upstream?.destroy();
    }

    function fail(code) {
      if (done) return;
      end();
      if (!answered) return refuse(socket, code, ref);
      note(code, ref);
      socket.destroy();
    }

    // Ends both sockets.
    function close() {
      end();
      socket.destroy();
    }

    // Until the 101, what the client sends is held (the head included) and goes upstream
    // only after the 101 was checked; past maxAnswerBytes the client is paused. Reading
    // on lets a client that leaves end the socket at once.
    const early = [head];
    let sent = head.length;
    function onEarly(chunk) {
      early.push(chunk);
      sent += chunk.length;
      if (sent > bounds.maxAnswerBytes) socket.pause();
    }
    socket.once("close", close);
    socket.on("error", close);
    socket.on("data", onEarly);
    if (sent <= bounds.maxAnswerBytes) socket.resume();

    const { secure, options } = upstreamOptions(record, req, target);
    try {
      upstream = (secure ? https : http).request(options);
    } catch {
      return fail("bad-request");
    }

    // Connected (and secured): the head is on its way, the answer's head is due.
    function ready() {
      clearTimeout(connectTimer);
      if (!done && !answered)
        headTimer = setTimeout(() => fail("timeout"), bounds.headMs);
    }
    upstream.on("socket", (connection) => {
      connection.once("connect", () => {
        connected = true;
        if (!secure) ready();
      });
      if (secure) {
        connection.once("secureConnect", () => {
          secured = true;
          ready();
        });
      }
    });
    upstream.on("error", () => {
      if (done || answered) return;
      fail(connected && secure && !secured ? "tls" : "unreachable");
    });
    upstream.on("response", (response) => passAnswer(response));
    upstream.on("upgrade", (response, connection, rest) =>
      switched(response, connection, rest),
    );
    upstream.end();

    function answerHead() {
      clearTimeout(connectTimer);
      clearTimeout(headTimer);
      idleTimer = setTimeout(() => fail("timeout"), bounds.idleMs);
    }

    // Any status but 101: the status, its headers and a bounded body, then close.
    function passAnswer(response) {
      if (done) return response.destroy();
      answerHead();
      const chunks = [];
      let size = 0;
      const write = () => {
        if (answered || done) return;
        const body = Buffer.concat(chunks).subarray(0, bounds.maxAnswerBytes);
        if (reflects([...response.rawHeaders, body.toString("latin1")], record))
          return fail("reflected");
        const headers = [
          ...keptHeaders(response.rawHeaders, droppedResponse),
          "Content-Length",
          String(body.length),
          "Connection",
          "close",
        ];
        answered = true;
        // Nothing more is read; the bounds stay until the client has the answer, and
        // what the client still sends is dropped, so it can read it.
        upstream.destroy();
        socket.removeListener("data", onEarly);
        socket.resume();
        const text = headText(response.statusCode, headers);
        socket.end(Buffer.concat([Buffer.from(text, "latin1"), body]), close);
      };
      response.on("error", () => {
        if (!answered) fail("unreachable");
      });
      response.on("data", (chunk) => {
        if (answered) return;
        touch();
        chunks.push(chunk);
        size += chunk.length;
        if (size >= bounds.maxAnswerBytes) write();
      });
      response.once("end", write);
      response.once("close", () => {
        if (!response.complete && !answered) fail("unreachable");
      });
    }

    function switched(response, connection, rest) {
      connection.on("error", () => {});
      if (done) return connection.destroy();
      answerHead();
      const { headers } = response;
      if (
        typeof headers.upgrade !== "string" ||
        headers.upgrade.toLowerCase() !== "websocket" ||
        headers["sec-websocket-accept"] !== expected
      ) {
        connection.destroy();
        return fail("unreachable");
      }
      if (reflects(response.rawHeaders, record)) {
        connection.destroy();
        return fail("reflected");
      }
      if (sent > bounds.maxBytes || rest.length > bounds.maxBytes) {
        connection.destroy();
        return fail("too-large");
      }
      const kept = [];
      for (let i = 0; i < response.rawHeaders.length; i += 2) {
        if (response.rawHeaders[i].toLowerCase() === errorHeader) continue;
        kept.push(response.rawHeaders[i], response.rawHeaders[i + 1]);
      }
      answered = true;
      // From here on the connection is what end() destroys, and either side closing
      // ends both.
      upstream = connection;
      connection.on("error", close);
      connection.once("close", close);
      socket.removeListener("data", onEarly);
      socket.write(headText(101, kept), "latin1");
      if (rest.length > 0) socket.write(rest);
      const held = Buffer.concat(early);
      if (held.length > 0) connection.write(held);
      pipe(socket, connection, sent);
      pipe(connection, socket, rest.length);
    }

    // Bytes from one socket to the other, counted, with back pressure. A side that
    // ends lets the other finish what it holds; then both are gone.
    function pipe(from, to, already) {
      let count = already;
      from.on("data", (chunk) => {
        touch();
        count += chunk.length;
        if (count > bounds.maxBytes) return fail("too-large");
        if (!to.write(chunk)) from.pause();
      });
      to.on("drain", () => from.resume());
      from.once("end", () => {
        if (!done) to.end(close);
      });
      from.resume();
    }
  }

  return (req, socket, head) => {
    try {
      open(req, socket, head);
    } catch {
      note("bad-request");
      socket.destroy();
    }
  };
}
