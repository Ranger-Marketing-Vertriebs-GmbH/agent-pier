// A vault forwarder on a temporary Unix socket, loopback destinations that record what
// reaches them, and a client for the forwarder socket. Socket paths stay under
// /tmp/apv- for the 104-byte limit of macOS.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { WebSocketServer } from "ws";
import {
  accessDigest,
  keyedTokenPath,
} from "../../server/features/ssh/vault-access-wire.js";
import {
  VAULT_TOKEN_HEADER,
  VAULT_TOKEN_PATH,
} from "../../server/features/ssh/vault-token-wire.js";
import {
  VaultAccess,
  forgetVaultAccess,
  vaultAccessFor,
} from "../../server/features/ssh/vault-access.js";
import { forwarderLimits, serveForwarder } from "../../vault/forwarder.mjs";
import { TokenFiles } from "../../vault/token-files.mjs";

// The access key of every forwarder a test file started, by socket.
const accessKeys = new Map();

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
 * key (`accessKey`; the forwarder knows its digest, or `digest` when given). `control(refs)`
 * is a keyed control header value for raw requests. The server's VaultAccess of the
 * socket (`access`, found by accessForSocket) holds the key and has seen protocol 10, so
 * the server's forwarder clients send keyed; it cannot probe the forwarder, so a test
 * that wants a probe passes its own access to the client. `alias(path)` gives a socket
 * in front of the forwarder (a test's proxy) such an access with the same key
 * (the fixture's own key: not with `accessKey` given).
 */
export async function startForwarder(
  t,
  { limits = forwarderLimits, maxTokens, accessKey: givenKey, digest } = {},
) {
  const folder = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(folder, "f.sock");
  forgetVaultAccess(socket);
  const access = vaultAccessFor(socket, { dataDir: folder });
  access.observe({ version: 10, digestKnown: true });
  const accessKey = givenKey ?? access.key();
  accessKeys.set(socket, accessKey);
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
    accessDigest: digest === undefined ? accessDigest(accessKey) : digest,
  });
  const aliases = [socket];
  function alias(path) {
    forgetVaultAccess(path);
    vaultAccessFor(path, { dataDir: folder }).observe({ version: 10, digestKnown: true });
    aliases.push(path);
    accessKeys.set(path, accessKey);
  }
  t.after(async () => {
    await closeServer(server, sockets);
    for (const path of aliases) forgetVaultAccess(path);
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
    access,
    alias,
    control: (refs) => `${accessKey},${refs}`,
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

/** Keys forwarderRequest's requests to `socket` (a daemon's forwarder) with `key`. */
export function keyForwarder(socket, key) {
  accessKeys.set(socket, key);
}

// A request keyed as the server sends it: the access key first in the control header, or
// the management path below the keyed prefix (vault-access-wire.js).
function keyedRequest(key, target, headers) {
  const name = Object.keys(headers).find(
    (header) => header.toLowerCase() === VAULT_TOKEN_HEADER.toLowerCase(),
  );
  // A value the test keyed itself (f.control) stays as it is.
  if (name !== undefined && String(headers[name]).startsWith(`${key},`))
    return { target, headers };
  if (name !== undefined)
    return { target, headers: { ...headers, [name]: `${key},${headers[name]}` } };
  const managed =
    typeof target === "string" &&
    (target === VAULT_TOKEN_PATH || target.startsWith(`${VAULT_TOKEN_PATH}/`));
  return { target: managed ? keyedTokenPath(key, target) : target, headers };
}

/**
 * One request through the forwarder socket; rejects when the answer ends short. To a
 * forwarder of startForwarder it goes keyed with that forwarder's access key, unless
 * `keyed: false` sends it exactly as given.
 */
export function forwarderRequest(
  socket,
  { method = "GET", path: given, headers: asked = {}, body, keyed = true },
) {
  const key = keyed ? accessKeys.get(socket) : undefined;
  const { target, headers } = key
    ? keyedRequest(key, given, asked)
    : { target: given, headers: asked };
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

/**
 * A server VaultAccess with its key in a fresh folder whose version probe answers
 * `vault.version` (and counts `vault.probes`) instead of asking a vault. `key` is its
 * key; `protocol` is what it has seen (null: nothing probed yet). With `unusable` the
 * key folder is left 0755, so the access has a `problem` and no key.
 */
export function scriptedAccess(t, { protocol = 10, version = protocol, unusable } = {}) {
  const dataDir = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  if (unusable) {
    fs.mkdirSync(path.join(dataDir, "vault-access"));
    fs.chmodSync(path.join(dataDir, "vault-access"), 0o755);
  }
  const vault = { version, probes: 0 };
  const access = new VaultAccess({
    dataDir,
    socket: path.join(dataDir, "none.sock"),
    log: { warn: () => {} },
    client: () => ({
      versionInfo: async () => {
        vault.probes += 1;
        return { version: vault.version, digestKnown: true };
      },
    }),
  });
  access.observe({ version: 10 });
  const key = access.key();
  access.protocol = protocol;
  return { access, key, vault };
}
