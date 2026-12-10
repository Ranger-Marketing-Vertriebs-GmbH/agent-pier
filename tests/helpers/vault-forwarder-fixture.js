// A vault forwarder on a temporary Unix socket, loopback destinations that record what
// reaches them, and a client for the forwarder socket. Socket paths stay under
// /tmp/apv- for the 104-byte limit of macOS.
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { WebSocketServer } from "ws";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import { forwarderLimits, serveForwarder } from "../../vault/forwarder.mjs";
import { TokenFiles } from "../../vault/token-files.mjs";

function closeServer(server, sockets) {
  for (const socket of sockets) socket.destroy();
  return new Promise((resolve) => server.close(() => resolve()));
}

function tracked(server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return sockets;
}

/**
 * Serves a forwarder on a fresh socket with its own token folder, audit file and access
 * key (`accessKey`; the forwarder knows its digest).
 */
export async function startForwarder(t, { limits = forwarderLimits, maxTokens } = {}) {
  const folder = fs.mkdtempSync("/tmp/apv-");
  const accessKey = randomBytes(32).toString("base64url");
  const socket = path.join(folder, "f.sock");
  const tokens = new TokenFiles({
    root: path.join(folder, "tokens"),
    ...(maxTokens ? { maxTokens } : {}),
  });
  const auditFile = path.join(folder, "audit.log");
  const logLines = [];
  const server = net.createServer();
  const sockets = tracked(server);
  await new Promise((resolve) => server.listen(socket, resolve));
  serveForwarder({
    server,
    tokens,
    auditFile,
    uid: 501,
    instanceId: randomUUID(),
    log: (line) => logLines.push(String(line)),
    limits,
    accessDigest: accessDigest(accessKey),
  });
  t.after(async () => {
    await closeServer(server, sockets);
    fs.rmSync(folder, { recursive: true, force: true });
  });
  function auditLines() {
    let text = "";
    try {
      text = fs.readFileSync(auditFile, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
  return {
    socket,
    tokens,
    auditLines,
    logLines,
    accessKey,
    connections: () => sockets.size,
  };
}

/**
 * A loopback HTTP destination. Each request is recorded at once; its `body` is filled
 * in when the request body has ended, and only then is `handler(req, res, entry)`
 * called (by default it answers 200 "ok").
 */
export async function startDestination(t, handler = (_req, res) => res.end("ok")) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const entry = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      rawHeaders: req.rawHeaders,
      body: null,
    };
    requests.push(entry);
    req.on("error", () => {});
    res.on("error", () => {});
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      entry.body = Buffer.concat(chunks);
      handler(req, res, entry);
    });
  });
  const sockets = tracked(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  t.after(() => closeServer(server, sockets));
  return { origin: `http://127.0.0.1:${port}`, port, requests, server };
}

/**
 * A loopback WebSocket destination: an http server whose upgrades go to a `ws`
 * WebSocketServer. Each handshake is recorded as `{ url, headers }`; `handleUpgrade(req,
 * socket, head)` answers it instead (a wrong accept, a 401, extra headers). Every
 * accepted WebSocket is kept in `sockets`, in order; `onConnection(ws, req)` handles it,
 * else it echoes text and binary messages.
 */
export async function startWebSocketDestination(t, { onConnection, handleUpgrade } = {}) {
  const handshakes = [];
  const sockets = [];
  const server = http.createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });
  const tcp = tracked(server);
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  server.on("upgrade", (req, socket, head) => {
    handshakes.push({ url: req.url, headers: req.headers });
    socket.on("error", () => {});
    if (handleUpgrade) return handleUpgrade(req, socket, head);
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.push(ws);
      ws.on("error", () => {});
      if (onConnection) return onConnection(ws, req);
      ws.on("message", (data, isBinary) => ws.send(data, { binary: isBinary }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  t.after(() => {
    for (const ws of sockets) ws.terminate();
    wss.close();
    return closeServer(server, tcp);
  });
  return { origin: `http://127.0.0.1:${port}`, port, handshakes, sockets };
}

/** One request through the forwarder socket; rejects when the answer ends short. */
export function forwarderRequest(
  socket,
  { method = "GET", path: target, headers = {}, body },
) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: socket, method, path: target, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
