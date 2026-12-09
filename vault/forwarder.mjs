// The HTTP forwarder of one vault instance: an HTTP/1.1 server on the instance's
// forwarder socket. A request that names a token record in `AgentPier-Vault-Token` is
// sent on by the vault itself to the record's origin, with the secret put into the
// header or the path segment the record names; the client never sees the secret. The
// destination comes from the record alone, never from the request. Without the control
// header only the token management under /.vault/tokens is served. One request per
// connection. The vault's own failures answer `AgentPier-Vault-Error: <code>` with an
// empty body; after the response head they cut both connections. Log lines carry a
// failure code and a ref, never a target, a header or a secret; audit lines carry the
// ref, the host and the outcome of management only.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { appendAudit } from "./audit.mjs";
import { createUpgradeHandler, upgradeLimits } from "./forwarder-upgrade.mjs";
import {
  VAULT_ERRORS,
  VAULT_ERROR_HEADER,
  VAULT_TOKEN_HEADER,
  VAULT_TOKEN_PATH,
  VAULT_TOKEN_PLACEHOLDER,
  basicToken,
  tokenOrigin,
  validRef,
} from "../server/features/ssh/vault-token-wire.js";

export const forwarderLimits = Object.freeze({
  maxRequests: 32,
  // Every budget at once (32 here, 64 of github, 256 of model-key, +128 of
  // agent-telegram, +32 of deepgram, +16 of brave, +16 of deepgram's upgrades) and 64
  // room for management requests and refusals: full budgets must not keep a long poll
  // from connecting.
  maxConnections: 608,
  clientHeadersMs: 10_000,
  connectMs: 10_000,
  headersMs: 120_000,
  idleMs: 60_000,
  requestMs: 1_800_000,
  maxBodyBytes: 67_108_864,
  maxManagementBytes: 65_536,
  // Kinds with their own bounds, over the ones above, and their own count of forwards
  // at once. A git pack has no useful size bound and a clone may take hours. A model
  // call streams for long, may think minutes before its head or between two chunks, and
  // many sessions call at once.
  kinds: Object.freeze({
    github: Object.freeze({
      maxRequests: 64,
      requestMs: 21_600_000,
      maxBodyBytes: Infinity,
    }),
    "model-key": Object.freeze({
      maxRequests: 256,
      idleMs: 300_000,
      headersMs: 600_000,
      requestMs: 3_600_000,
      maxBodyBytes: 134_217_728,
    }),
    // Agents' own bots long-poll; Deepgram has its own count; a search is small and quick.
    "agent-telegram": Object.freeze({ maxRequests: 128 }),
    deepgram: Object.freeze({ maxRequests: 32, upgrade: upgradeLimits }),
    brave: Object.freeze({ maxRequests: 16, headersMs: 30_000, maxBodyBytes: 4_194_304 }),
  }),
});

const controlHeader = VAULT_TOKEN_HEADER.toLowerCase();
const errorHeader = VAULT_ERROR_HEADER.toLowerCase();
const hopByHop = [
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];
// The body's framing is never taken from the raw headers (a Connection header may name
// content-length): it is set again from what the parser saw.
const droppedRequest = new Set([
  ...hopByHop,
  "host",
  "expect",
  "content-length",
  controlHeader,
  "accept-encoding",
]);
const droppedResponse = new Set([...hopByHop, "content-length", errorHeader]);
// The methods a forwarded request may use. TRACE would make a destination echo the
// request head, the placed secret included; CONNECT and OPTIONS have no use here.
const forwardedMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const managedPrefix = `${VAULT_TOKEN_PATH}/`;
const rawBadRequest =
  `HTTP/1.1 400 Bad Request\r\n${VAULT_ERROR_HEADER}: bad-request\r\n` +
  "Content-Length: 0\r\nConnection: close\r\n\r\n";

// The header names a Connection header lists, lowercase, from raw header pairs.
function connectionNames(rawHeaders) {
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
function keptHeaders(rawHeaders, dropped) {
  const named = connectionNames(rawHeaders);
  const kept = [];
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i].toLowerCase();
    if (!dropped.has(name) && !named.has(name))
      kept.push(rawHeaders[i], rawHeaders[i + 1]);
  }
  return kept;
}

// Whether any response header name or value carries the secret, also percent-encoded;
// for a pre-encoded `Basic` value also the password inside it.
function reflects(rawHeaders, { secret, placement }) {
  const raw = [secret];
  const inner = placement.prefix === "Basic " ? basicToken(secret) : null;
  if (inner) raw.push(inner);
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
 * origin form; for a path placement exactly one segment before the query must be
 * `prefix + placeholder`, and the placeholder must not appear anywhere else. A target with
 * a fragment is refused.
 */
function upstreamPath(target, { placement, secret }) {
  if (typeof target !== "string" || !target.startsWith("/") || target.includes("#"))
    return null;
  if (placement.in !== "path") return target;
  if (target.split(VAULT_TOKEN_PLACEHOLDER).length !== 2) return null;
  const query = target.indexOf("?");
  const segments = (query === -1 ? target : target.slice(0, query)).split("/");
  const index = segments.indexOf(placement.prefix + VAULT_TOKEN_PLACEHOLDER);
  if (index === -1) return null;
  segments[index] = placement.prefix + secret;
  return segments.join("/") + (query === -1 ? "" : target.slice(query));
}

/**
 * Serves the forwarder on `server` (a bound net.Server): its connections are handed to
 * an http.Server that never listens itself.
 */
export function serveForwarder({
  server,
  tokens,
  auditFile,
  uid,
  instanceId,
  log = () => {},
  limits = forwarderLimits,
}) {
  // Forwards at once per budget: a kind with its own bounds, or "" for the others.
  const active = new Map();
  const headerTimers = new WeakMap();

  const note = (code, ref) =>
    log(
      `forwarder of instance ${instanceId}: ${code}${validRef(ref) ? ` (token ${ref})` : ""}`,
    );

  function audit(details) {
    try {
      appendAudit(auditFile, { uid, instanceId, ...details });
    } catch {
      log(`forwarder of instance ${instanceId}: cannot write the audit log`);
    }
  }

  // Ends an answer. A body still arriving is cut 1 s after the answer went out: closed at
  // once, a client still sending fails its write (EPIPE) before it reads the answer.
  function finish(req, res, body) {
    const { socket } = req;
    const soon = socket.destroySoon;
    // `complete` is read once the answer went out: a bodyless request is complete then.
    socket.destroySoon = () => (req.complete ? soon.call(socket) : socket.end());
    setTimeout(() => req.complete || socket.destroy(), 1_000).unref();
    res.end(body);
  }

  function refuse(req, res, code, ref) {
    note(code, ref);
    res.writeHead(VAULT_ERRORS[code], [
      VAULT_ERROR_HEADER,
      code,
      "Content-Length",
      "0",
      "Connection",
      "close",
    ]);
    finish(req, res);
  }

  function answer(req, res, status, value) {
    if (value === undefined) {
      res.writeHead(status, ["Connection", "close"]);
      return finish(req, res);
    }
    const body = JSON.stringify(value);
    res.writeHead(status, [
      "Content-Type",
      "application/json",
      "Content-Length",
      String(Buffer.byteLength(body)),
      "Connection",
      "close",
    ]);
    finish(req, res, body);
  }

  function rawRefuse(socket) {
    clearTimeout(headerTimers.get(socket));
    log(`forwarder of instance ${instanceId}: bad-request`);
    if (socket.writable) socket.end(rawBadRequest, () => socket.destroy());
    else socket.destroy();
  }

  // Node enforces no head or request timeout for a server that never listens; the
  // connection timer below bounds the request head.
  const httpServer = http.createServer({ requestTimeout: 0 });
  httpServer.maxRequestsPerSocket = 1;
  httpServer.on("error", (error) =>
    log(`forwarder of instance ${instanceId}: ${error?.code ?? "error"}`),
  );
  httpServer.on("clientError", (error, socket) => {
    if (error?.code === "ECONNRESET" || socket._httpMessage?.headersSent)
      socket.destroy();
    else rawRefuse(socket);
  });
  httpServer.on("connect", (_req, socket) => rawRefuse(socket));
  const upgrade = createUpgradeHandler({
    tokens,
    limits,
    note,
    keptHeaders,
    droppedRequest,
    droppedResponse,
    reflects,
    upstreamPath,
  });
  httpServer.on("upgrade", (req, socket, head) => {
    clearTimeout(headerTimers.get(socket));
    upgrade(req, socket, head);
  });
  httpServer.on("request", (req, res) => {
    clearTimeout(headerTimers.get(req.socket));
    req.on("error", () => {});
    res.on("error", () => {});
    try {
      const ref = req.headers[controlHeader];
      if (ref !== undefined) forward(req, res, ref);
      else manage(req, res);
    } catch (error) {
      log(`forwarder of instance ${instanceId}: failed (${error?.code ?? "error"})`);
      req.socket.destroy();
    }
  });

  server.maxConnections = limits.maxConnections;
  server.on("error", (error) =>
    log(`forwarder of instance ${instanceId}: ${error?.code ?? "error"}`),
  );
  server.on("connection", (socket) => {
    socket.on("error", () => {});
    // Until the request head is in.
    const timer = setTimeout(() => socket.destroy(), limits.clientHeadersMs);
    headerTimers.set(socket, timer);
    socket.once("close", () => clearTimeout(timer));
    httpServer.emit("connection", socket);
  });

  // --- Token management -------------------------------------------------------------

  function manage(req, res) {
    const { method, url } = req;
    if (method === "GET" && url === VAULT_TOKEN_PATH) {
      return answer(req, res, 200, { tokens: tokens.list() });
    }
    const ref = url.startsWith(managedPrefix) ? url.slice(managedPrefix.length) : "";
    if (!ref || ref.includes("/") || (method !== "PUT" && method !== "DELETE")) {
      return refuse(req, res, "bad-request");
    }
    if (method === "DELETE") return remove(req, res, ref);
    readJson(req, res, ref);
  }

  function remove(req, res, ref) {
    if (!validRef(ref)) return answer(req, res, 400, { error: "invalid" });
    let record = null;
    try {
      record = tokens.get(ref);
    } catch {
      // Removed all the same; the audit line names no host.
    }
    if (tokens.remove(ref)) {
      audit({
        action: "token-remove",
        ref,
        ...(record ? { host: new URL(record.origin).hostname } : {}),
      });
    }
    answer(req, res, 204);
  }

  function auditPut(ref, origin, outcome) {
    const valid = tokenOrigin(origin);
    audit({
      action: "token-put",
      ...(validRef(ref) ? { ref } : {}),
      ...(valid ? { host: new URL(valid).hostname } : {}),
      outcome,
    });
  }

  function readJson(req, res, ref) {
    const declared = req.headers["content-length"];
    if (declared !== undefined && Number(declared) > limits.maxManagementBytes) {
      auditPut(ref, undefined, "refused");
      return answer(req, res, 413, { error: "invalid" });
    }
    // The whole body is bounded like the request head.
    const timer = setTimeout(() => req.socket.destroy(), limits.clientHeadersMs);
    req.once("end", () => clearTimeout(timer));
    req.socket.once("close", () => clearTimeout(timer));
    const chunks = [];
    let size = 0;
    let over = false;
    req.on("data", (chunk) => {
      if (over) return;
      size += chunk.length;
      if (size <= limits.maxManagementBytes) return chunks.push(chunk);
      over = true;
      auditPut(ref, undefined, "refused");
      answer(req, res, 413, { error: "invalid" });
    });
    req.on("end", () => {
      if (over) return;
      try {
        store(req, res, ref, Buffer.concat(chunks).toString("utf8"));
      } catch (error) {
        log(`forwarder of instance ${instanceId}: failed (${error?.code ?? "error"})`);
        req.socket.destroy();
      }
    });
  }

  const putRefusals = {
    VAULT_TOKEN_INVALID: [400, "invalid"],
    VAULT_TOKEN_CONFLICT: [409, "conflict"],
    VAULT_TOKEN_LIMIT: [507, "limit"],
  };

  function store(req, res, ref, text) {
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      // Refused below.
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      auditPut(ref, undefined, "refused");
      return answer(req, res, 400, { error: "invalid" });
    }
    const { kind, origin, placement, secret } = body;
    let result;
    try {
      result = tokens.put({ ref, kind, origin, placement, secret });
    } catch (error) {
      auditPut(ref, origin, "refused");
      const refusal = putRefusals[error?.code];
      if (refusal) return answer(req, res, refusal[0], { error: refusal[1] });
      log(`forwarder of instance ${instanceId}: put failed (${error?.code ?? "error"})`);
      return answer(req, res, 500, { error: "failed" });
    }
    if (result === "same") return answer(req, res, 200, { result: "same" });
    auditPut(ref, origin, "stored");
    answer(req, res, 201, { result: "stored" });
  }

  // --- Forwarding -------------------------------------------------------------------

  function upstreamOptions(record, req, target) {
    const url = new URL(record.origin);
    const secure = url.protocol === "https:";
    const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
    const headers = ["Host", url.host, ...keptHeaders(req.rawHeaders, droppedRequest)];
    const { placement } = record;
    if (placement.in === "header") {
      for (let i = headers.length - 2; i >= 2; i -= 2) {
        if (headers[i].toLowerCase() === placement.name) headers.splice(i, 2);
      }
      headers.push(placement.name, placement.prefix + record.secret);
    }
    headers.push("Accept-Encoding", "identity");
    const length = req.headers["content-length"];
    if (length !== undefined) headers.push("Content-Length", length);
    else if (req.headers["transfer-encoding"])
      headers.push("Transfer-Encoding", "chunked");
    return {
      secure,
      options: {
        protocol: url.protocol,
        hostname,
        port: Number(url.port) || (secure ? 443 : 80),
        method: req.method,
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

  function forward(req, res, ref) {
    if (!forwardedMethods.has(req.method)) return refuse(req, res, "bad-request", ref);
    const record = tokens.get(ref);
    if (!record) return refuse(req, res, "unknown-token", ref);
    const target = upstreamPath(req.url, record);
    if (target === null) return refuse(req, res, "bad-request", ref);
    const own = Object.hasOwn(limits.kinds ?? {}, record.kind)
      ? limits.kinds[record.kind]
      : null;
    const bounds = { ...limits, ...own };
    const budget = own ? record.kind : "";
    const declared = req.headers["content-length"];
    if (declared !== undefined && Number(declared) > bounds.maxBodyBytes) {
      return refuse(req, res, "too-large", ref);
    }
    const running = active.get(budget) ?? 0;
    if (running >= bounds.maxRequests) return refuse(req, res, "busy", ref);
    active.set(budget, running + 1);

    let upstream = null;
    let done = false;
    let headWritten = false;
    let connected = false;
    let secured = false;
    let connectTimer = null;
    let headersTimer = null;
    let idleTimer = null;
    const requestTimer = setTimeout(() => fail("timeout"), bounds.requestMs);

    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail("timeout"), bounds.idleMs);
    };
    const disarmIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = null;
    };
    const touch = () => idleTimer?.refresh();

    // The one way a forwarded request ends, whatever ended it.
    function end() {
      if (done) return;
      done = true;
      active.set(budget, active.get(budget) - 1);
      clearTimeout(requestTimer);
      clearTimeout(connectTimer);
      clearTimeout(headersTimer);
      disarmIdle();
      req.removeListener("data", onRequestData);
      upstream?.destroy();
    }

    function fail(code) {
      if (done) return;
      end();
      if (!headWritten) return refuse(req, res, code, ref);
      note(code, ref);
      req.socket.destroy();
    }

    res.once("close", end);

    const { secure, options } = upstreamOptions(record, req, target);
    try {
      upstream = (secure ? https : http).request(options);
    } catch {
      return fail("bad-request");
    }
    connectTimer = setTimeout(() => fail("timeout"), bounds.connectMs);

    function ready() {
      clearTimeout(connectTimer);
      // The request body flows: until it is sent, idle time counts.
      if (!upstream.writableFinished) armIdle();
    }
    upstream.on("socket", (socket) => {
      socket.once("connect", () => {
        connected = true;
        if (!secure) ready();
      });
      if (secure) {
        socket.once("secureConnect", () => {
          secured = true;
          ready();
        });
      }
    });
    upstream.on("error", () => {
      if (done) return;
      if (!connected) return fail("unreachable");
      fail(secure && !secured ? "tls" : "unreachable");
    });
    upstream.on("finish", () => {
      if (done || headWritten) return;
      // Sent completely: wait for the head, however long a poll takes, up to headersMs.
      disarmIdle();
      headersTimer = setTimeout(() => fail("timeout"), bounds.headersMs);
    });
    upstream.on("response", (response) => respond(response));
    // A 101 is no response the forwarder passes on.
    upstream.on("upgrade", (_response, socket) => {
      socket.destroy();
      fail("unreachable");
    });

    // The request body, counted; the upstream request buffers until it is connected.
    let sent = 0;
    function onRequestData(chunk) {
      touch();
      sent += chunk.length;
      if (sent > bounds.maxBodyBytes) return fail("too-large");
      if (!upstream.write(chunk)) req.pause();
    }
    upstream.on("drain", () => req.resume());
    req.on("data", onRequestData);
    req.once("end", () => {
      if (!done) upstream.end();
    });

    function respond(response) {
      if (done) return response.destroy();
      clearTimeout(connectTimer);
      clearTimeout(headersTimer);
      response.on("error", () => fail("unreachable"));
      response.once("close", () => {
        if (!response.complete) fail("unreachable");
      });
      const status = response.statusCode;
      const length = response.headers["content-length"];
      const bodyless = req.method === "HEAD" || status === 204 || status === 304;
      if (!bodyless && length !== undefined && Number(length) > bounds.maxBodyBytes) {
        return fail("too-large");
      }
      if (reflects(response.rawHeaders, record)) return fail("reflected");
      try {
        res.writeHead(status, [
          ...keptHeaders(response.rawHeaders, droppedResponse),
          ...(length === undefined ? [] : ["Content-Length", length]),
          "Connection",
          "close",
        ]);
      } catch {
        return fail("unreachable");
      }
      headWritten = true;
      armIdle();
      let received = 0;
      response.on("data", (chunk) => {
        if (done) return;
        touch();
        received += chunk.length;
        if (received > bounds.maxBodyBytes) return fail("too-large");
        if (!res.write(chunk)) response.pause();
      });
      res.on("drain", () => response.resume());
      response.once("end", () => {
        if (done) return;
        disarmIdle();
        res.end();
      });
    }
  }
}
