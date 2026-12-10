import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { keyedTokenPath } from "../../server/features/ssh/vault-access-wire.js";
import { VAULT_TOKEN_HEADER } from "../../server/features/ssh/vault-token-wire.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import {
  forwarderRequest,
  startDestination,
  startForwarder,
} from "../helpers/vault-forwarder-fixture.js";

const SECRET = `tok-${randomUUID()}`;
const bearer = { in: "header", name: "authorization", prefix: "Bearer " };

function put(f, record) {
  const ref = randomUUID();
  f.tokens.put({ ref, kind: "plane", secret: SECRET, ...record });
  return ref;
}

const vaultError = (res) => res.headers["agentpier-vault-error"];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const limited = (t, limits) =>
  startForwarder(t, { limits: { ...forwarderLimits, ...limits } });

async function until(check, message, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await delay(10);
  }
}

// A TCP server that accepts and never answers; `closed` counts the sockets that went.
async function silentServer(t) {
  const sockets = new Set();
  const state = { accepted: 0, closed: 0 };
  const server = net.createServer((socket) => {
    state.accepted += 1;
    sockets.add(socket);
    // Reading, so that the client closing is seen.
    socket.resume();
    socket.on("error", () => {});
    socket.once("close", () => (state.closed += 1));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  return { port: server.address().port, state };
}

// A request whose body the test writes itself; resolves with the answer or rejects.
function openRequest(socket, { method = "POST", path: target = "/x", headers }) {
  const req = http.request({
    socketPath: socket,
    method,
    path: target,
    headers,
    agent: false,
  });
  const answer = new Promise((resolve, reject) => {
    req.on("response", (res) => {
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
    });
    req.on("error", reject);
  });
  return { req, answer };
}

let tlsFolder;
let tlsKey;
let tlsCert;

test.before(() => {
  tlsFolder = fs.mkdtempSync(path.join(os.tmpdir(), "apv-tls-"));
  const result = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      "key.pem",
      "-out",
      "cert.pem",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { cwd: tlsFolder, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  tlsKey = fs.readFileSync(path.join(tlsFolder, "key.pem"));
  tlsCert = fs.readFileSync(path.join(tlsFolder, "cert.pem"));
});

test.after(() => fs.rmSync(tlsFolder, { recursive: true, force: true }));

test("an unreachable destination answers unreachable", async (t) => {
  const f = await startForwarder(t);
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const ref = put(f, { origin: `http://127.0.0.1:${port}`, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 502);
  assert.equal(vaultError(res), "unreachable");
  assert.equal(res.body.length, 0);
});

test("an untrusted certificate answers tls", async (t) => {
  const f = await startForwarder(t);
  let reached = 0;
  const server = https.createServer({ key: tlsKey, cert: tlsCert }, (_req, res) => {
    reached += 1;
    res.end("ok");
  });
  server.on("tlsClientError", () => {});
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const ref = put(f, {
    origin: `https://127.0.0.1:${server.address().port}`,
    placement: bearer,
  });
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 502);
  assert.equal(vaultError(res), "tls");
  assert.equal(reached, 0);
});

test("a destination that accepts and never answers TLS times out after connectMs", async (t) => {
  const f = await limited(t, { connectMs: 200 });
  const silent = await silentServer(t);
  const ref = put(f, { origin: `https://127.0.0.1:${silent.port}`, placement: bearer });
  const started = Date.now();
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 504);
  assert.equal(vaultError(res), "timeout");
  assert.ok(Date.now() - started < 2000);
  await until(() => silent.state.closed === 1, "the upstream connection to close");
});

test("a client that goes away during the TLS handshake ends the upstream connection", async (t) => {
  const f = await startForwarder(t);
  const silent = await silentServer(t);
  const ref = put(f, { origin: `https://127.0.0.1:${silent.port}`, placement: bearer });
  const { req, answer } = openRequest(f.socket, {
    method: "GET",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  answer.catch(() => {});
  req.end();
  await until(() => silent.state.accepted === 1, "the upstream connection");
  req.destroy();
  await until(() => silent.state.closed === 1, "the upstream connection to close", 1000);
});

test("no response head within headersMs answers timeout", async (t) => {
  const f = await limited(t, { headersMs: 200 });
  const d = await startDestination(t, () => {});
  const ref = put(f, { origin: d.origin, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 504);
  assert.equal(vaultError(res), "timeout");
  assert.equal(d.requests.length, 1);
});

test("a response body that stalls for idleMs is cut", async (t) => {
  const f = await limited(t, { idleMs: 200 });
  let upstreamClosed = false;
  const d = await startDestination(t, (req, res) => {
    req.socket.once("close", () => (upstreamClosed = true));
    res.writeHead(200, { "content-length": "10" });
    res.write("a");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  await assert.rejects(
    forwarderRequest(f.socket, {
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    }),
  );
  await until(() => upstreamClosed, "the upstream connection to close");
});

test("a request body that stalls for idleMs answers timeout", async (t) => {
  const f = await limited(t, { idleMs: 200 });
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  const { req, answer } = openRequest(f.socket, {
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref), "content-length": "100" },
  });
  req.write("x".repeat(10));
  const res = await answer;
  req.destroy();
  assert.equal(res.status, 504);
  assert.equal(vaultError(res), "timeout");
});

test("a request ends after requestMs", async (t) => {
  const f = await limited(t, { requestMs: 300 });
  const d = await startDestination(t, (_req, res) => {
    res.writeHead(200);
    const timer = setInterval(() => res.write("."), 30);
    res.once("close", () => clearInterval(timer));
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  const started = Date.now();
  await assert.rejects(
    forwarderRequest(f.socket, {
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    }),
  );
  const took = Date.now() - started;
  assert.ok(took >= 250 && took < 2000, `took ${took} ms`);
});

test("a declared request body over the limit answers too-large before connecting", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    method: "POST",
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref), "content-length": "1025" },
    body: Buffer.alloc(1025, 1),
  });
  assert.equal(res.status, 413);
  assert.equal(vaultError(res), "too-large");
  assert.equal(d.requests.length, 0);
});

test("a client still sending a body over the limit reads its too-large answer", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  // More than the socket buffers take: the client is still writing when the answer
  // comes, and a connection closed at once would fail its write (EPIPE) first.
  const size = 8 * 1024 * 1024;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const res = await forwarderRequest(f.socket, {
      method: "POST",
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref), "content-length": String(size) },
      body: Buffer.alloc(size, 1),
    });
    assert.equal(res.status, 413);
    assert.equal(vaultError(res), "too-large");
  }
  assert.equal(d.requests.length, 0);
});

test("a refused client that keeps its side open is cut about a second after the answer", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  // A client that declares a large body, sends none of it and never ends its side.
  const client = net.connect({ path: f.socket, allowHalfOpen: true });
  t.after(() => client.destroy());
  client.on("error", () => {});
  let text = "";
  let answered = 0;
  client.on("data", (chunk) => {
    text += chunk.toString("latin1");
    if (!answered && text.includes("\r\n\r\n")) answered = Date.now();
  });
  client.write(
    `POST /x HTTP/1.1\r\nHost: vault\r\n${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n` +
      "Content-Length: 8388608\r\n\r\n",
  );
  await until(() => answered, "the refusal", 3000);
  assert.match(text, /^HTTP\/1\.1 413 /);
  assert.match(text.toLowerCase(), /agentpier-vault-error: too-large/);
  // The forwarder's own socket of this connection goes, whatever the client does.
  assert.equal(f.connections(), 1);
  await until(() => f.connections() === 0, "the forwarder to close the connection", 3000);
  const held = Date.now() - answered;
  assert.ok(held >= 800 && held <= 2500, `${held} ms`);
  assert.equal(d.requests.length, 0);

  // A bodyless request's refusal closes at once, as before.
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(randomUUID()) },
  });
  assert.equal(vaultError(res), "unknown-token");
  await until(() => f.connections() === 0, "a bodyless refusal to close at once", 300);
});

test("a complete request's long answer reaches a reader that stalls over a second", async (t) => {
  const count = 1000;
  const f = await startForwarder(t);
  // A list far larger than any socket buffer: long origins and placements, served
  // by a stubbed list (the forwarder answers tokens.list() as it is).
  const label = (c) => c.repeat(60);
  const origin = `https://${["a", "b", "c", "d"].map(label).join(".")}.test`;
  const placement = {
    in: "header",
    name: `x-${"n".repeat(60)}`,
    prefix: "p".repeat(32),
  };
  f.tokens.list = () =>
    Array.from({ length: count }, () => ({
      ref: randomUUID(),
      kind: "plane",
      origin,
      placement,
    }));
  const client = net.connect(f.socket);
  t.after(() => client.destroy());
  client.on("error", () => {});
  const chunks = [];
  const closed = new Promise((resolve) => client.once("close", resolve));
  client.write(
    `GET ${keyedTokenPath(f.accessKey, "/.vault/tokens")} HTTP/1.1\r\nHost: vault\r\n` +
      "Connection: close\r\n\r\n",
  );
  client.pause();
  await delay(1500);
  client.on("data", (chunk) => chunks.push(chunk));
  client.resume();
  await closed;
  const text = Buffer.concat(chunks).toString("latin1");
  const split = text.indexOf("\r\n\r\n");
  assert.match(text, /^HTTP\/1\.1 200 /);
  const declared = Number(/\r\ncontent-length: (\d+)/i.exec(text.slice(0, split))[1]);
  assert.ok(declared > 4 * 65_536, `${declared} bytes`);
  assert.equal(Buffer.byteLength(text.slice(split + 4), "latin1"), declared);
  assert.equal(JSON.parse(text.slice(split + 4)).tokens.length, count);
});

test("a body of exactly the limit passes in both directions", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t, (_req, res) => res.end(Buffer.alloc(1024, 3)));
  const ref = put(f, { origin: d.origin, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    method: "POST",
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    body: Buffer.alloc(1024, 1),
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1024);
  assert.equal(d.requests[0].body.length, 1024);
});

test("a chunked request body that grows past the limit answers too-large", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  const { req, answer } = openRequest(f.socket, {
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  req.write(Buffer.alloc(1000, 1));
  req.end(Buffer.alloc(1000, 2));
  const res = await answer;
  assert.equal(res.status, 413);
  assert.equal(vaultError(res), "too-large");
  assert.ok(d.requests.every((r) => r.body === null));
});

test("a declared response body over the limit answers too-large", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t, (_req, res) => res.end(Buffer.alloc(1025, 1)));
  const ref = put(f, { origin: d.origin, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 413);
  assert.equal(vaultError(res), "too-large");
  assert.equal(res.body.length, 0);
});

test("a response body that grows past the limit is cut", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t, (_req, res) => {
    res.writeHead(200);
    res.write(Buffer.alloc(1000, 1));
    setTimeout(() => res.end(Buffer.alloc(1000, 2)), 20);
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  await assert.rejects(
    forwarderRequest(f.socket, {
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    }),
  );
});

test("the 33rd request at once answers busy and management still answers", async (t) => {
  const f = await limited(t, { maxRequests: 2 });
  const held = [];
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/hold") held.push(res);
    else res.end("ok");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  const send = (target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
  const first = send("/hold");
  const second = send("/hold");
  await until(() => held.length === 2, "two held requests");
  const third = await send("/x");
  assert.equal(third.status, 503);
  assert.equal(vaultError(third), "busy");
  const listed = await forwarderRequest(f.socket, { path: "/.vault/tokens" });
  assert.equal(listed.status, 200);
  for (const res of held) res.end("done");
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  const after = await send("/x");
  assert.equal(after.status, 200);
  assert.equal(after.body.toString(), "ok");
});

test("a request that ends early frees its place exactly once", async (t) => {
  const f = await limited(t, { maxRequests: 2 });
  const held = [];
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/hold") {
      held.push(res);
      req.socket.once("close", () => (res.gone = true));
    } else if (req.url === "/fail") req.socket.destroy();
    else res.end("ok");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  const send = (target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
  const busy = async () => {
    const res = await send("/x");
    assert.equal(res.status, 503);
    assert.equal(vaultError(res), "busy");
  };

  // A client that goes away while another request is held.
  const kept = send("/hold");
  const { req, answer } = openRequest(f.socket, {
    method: "GET",
    path: "/hold",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  answer.catch(() => {});
  req.end();
  await until(() => held.length === 2, "two held requests");
  const aborted = held[1];
  req.destroy();
  await until(() => aborted.gone, "the aborted upstream");
  await delay(50);
  const replacement = send("/hold");
  await until(() => held.length === 3, "the replacement request");
  await busy();

  // A request that fails while another is held.
  held[0].end("done");
  assert.equal((await kept).status, 200);
  const failed = await send("/fail");
  assert.equal(failed.status, 502);
  assert.equal(vaultError(failed), "unreachable");
  await delay(50);
  const another = send("/hold");
  await until(() => held.length === 4, "another held request");
  await busy();

  held[2].end("done");
  held[3].end("done");
  assert.equal((await replacement).status, 200);
  assert.equal((await another).status, 200);
});

test("a client that goes away ends the upstream request at once", async (t) => {
  const f = await startForwarder(t);
  let upstreamClosed;
  const closed = new Promise((resolve) => (upstreamClosed = resolve));
  const d = await startDestination(t, (req) => req.socket.once("close", upstreamClosed));
  const ref = put(f, { origin: d.origin, placement: bearer });
  const { req, answer } = openRequest(f.socket, {
    method: "GET",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  answer.catch(() => {});
  req.end();
  await until(() => d.requests.length === 1, "the upstream request");
  req.destroy();
  let timer;
  const deadline = new Promise((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("the upstream request is still open")),
      1000,
    );
  });
  try {
    await Promise.race([closed, deadline]);
  } finally {
    clearTimeout(timer);
  }
});

test("a long poll stays open beside other requests", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/poll") setTimeout(() => res.end("polled"), 1500);
    else res.end("ok");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  const send = (target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
  const poll = send("/poll");
  let pollDone = false;
  poll.then(() => (pollDone = true));
  for (let i = 0; i < 5; i += 1) assert.equal((await send(`/n${i}`)).status, 200);
  assert.equal(pollDone, false);
  const res = await poll;
  assert.equal(res.status, 200);
  assert.equal(res.body.toString(), "polled");
});

test("a 50 MB upload arrives byte for byte", { timeout: 60_000 }, async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (_req, res, entry) =>
    res.end(createHash("sha256").update(entry.body).digest("hex")),
  );
  const ref = put(f, { origin: d.origin, placement: bearer });
  const body = Buffer.alloc(50 * 1024 * 1024, 7);
  const res = await forwarderRequest(f.socket, {
    method: "POST",
    path: "/upload",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    body,
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.toString(), createHash("sha256").update(body).digest("hex"));
});

test("a body without a time bound is cut on a management request", async (t) => {
  const f = await limited(t, { clientHeadersMs: 300 });
  const started = Date.now();
  const closed = await new Promise((resolve) => {
    const client = net.connect(f.socket);
    let answer = "";
    client.on("data", (chunk) => (answer += chunk));
    client.on("error", () => {});
    client.on("close", () => resolve(answer));
    client.write(
      `PUT ${keyedTokenPath(f.accessKey, `/.vault/tokens/${randomUUID()}`)} HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\n{`,
    );
  });
  const took = Date.now() - started;
  assert.ok(took >= 250 && took < 2000, `took ${took} ms`);
  assert.equal(closed, "");
  assert.deepEqual(f.tokens.list(), []);
});

test("a destination that switches protocols answers unreachable", async (t) => {
  const f = await startForwarder(t);
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("data", () =>
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n",
      ),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  const ref = put(f, {
    origin: `http://127.0.0.1:${server.address().port}`,
    placement: bearer,
  });
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 502);
  assert.equal(vaultError(res), "unreachable");
});

// --- Bounds of kind github --------------------------------------------------------

// A github record carries a Basic value of a token (vault-token-wire.js validSecret).
function putKind(f, kind, record) {
  const ref = randomUUID();
  const secret =
    kind === "github"
      ? Buffer.from(`x-access-token:${SECRET}`).toString("base64")
      : SECRET;
  f.tokens.put({ ref, kind, secret, ...record });
  return ref;
}

test("a github record passes a body over maxBodyBytes in both directions", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t, (req, res, entry) => {
    if (req.url === "/down") res.end(Buffer.alloc(4096, 5));
    else res.end(String(entry.body.length));
  });
  const ref = putKind(f, "github", { origin: d.origin, placement: bearer });
  const response = await forwarderRequest(f.socket, {
    method: "POST",
    path: "/up",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    body: Buffer.alloc(4096, 1),
  });
  const up = { status: response.status, received: Number(response.body.toString()) };
  assert.equal(up.status, 200);
  assert.equal(up.received, 4096);
  // Chunked as well: no declared length to check up front.
  const { req, answer: chunked } = openRequest(f.socket, {
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  req.write(Buffer.alloc(3000, 1));
  req.end(Buffer.alloc(3000, 2));
  assert.equal((await chunked).body.toString(), "6000");
  const down = await forwarderRequest(f.socket, {
    path: "/down",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(down.status, 200);
  assert.equal(down.body.length, 4096);
});

test("a plane record with the same body still answers too-large", async (t) => {
  const f = await limited(t, { maxBodyBytes: 1024 });
  const d = await startDestination(t);
  const ref = putKind(f, "plane", { origin: d.origin, placement: bearer });
  const answer = await forwarderRequest(f.socket, {
    method: "POST",
    path: "/up",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    body: Buffer.alloc(4096, 1),
  });
  assert.equal(answer.status, 413);
  assert.equal(answer.headers["agentpier-vault-error"], "too-large");
  assert.equal(d.requests.length, 0);
});

test("github forwards have their own budget", async (t) => {
  const f = await limited(t, { maxRequests: 2, kinds: { github: { maxRequests: 3 } } });
  const held = [];
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/hold") held.push(res);
    else res.end("ok");
  });
  const plane = putKind(f, "plane", { origin: d.origin, placement: bearer });
  const github = putKind(f, "github", { origin: d.origin, placement: bearer });
  const send = (ref, target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
  const open = [send(plane, "/hold"), send(plane, "/hold")];
  await until(() => held.length === 2, "two held plane requests");
  for (let i = 0; i < 3; i += 1) open.push(send(github, "/hold"));
  await until(() => held.length === 5, "three held github requests");
  const fourthGithub = await send(github, "/x");
  assert.equal(fourthGithub.status, 503);
  assert.equal(fourthGithub.headers["agentpier-vault-error"], "busy");
  const thirdPlane = await send(plane, "/x");
  assert.equal(thirdPlane.status, 503);
  assert.equal(thirdPlane.headers["agentpier-vault-error"], "busy");
  // After one github request ends, the next github request is forwarded.
  held[2].end("done");
  assert.equal((await open[2]).status, 200);
  const next = await send(github, "/x");
  assert.equal(next.status, 200);
  assert.equal(next.body.toString(), "ok");
  // Plane is still full, also for a kind named like an object member.
  assert.equal(vaultError(await send(plane, "/x")), "busy");
  const member = putKind(f, "constructor", { origin: d.origin, placement: bearer });
  assert.equal(vaultError(await send(member, "/x")), "busy");
  for (const res of held) res.end("done");
  for (const pending of open) assert.equal((await pending).status, 200);
});

test("a full github budget leaves connections for the other kinds", async (t) => {
  assert.ok(
    forwarderLimits.maxConnections >
      forwarderLimits.maxRequests +
        forwarderLimits.kinds.github.maxRequests +
        forwarderLimits.kinds["model-key"].maxRequests,
  );
  const f = await limited(t, {
    maxConnections: 6,
    maxRequests: 2,
    kinds: { github: { maxRequests: 3 } },
  });
  const held = [];
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/hold") held.push(res);
    else res.end("ok");
  });
  const plane = putKind(f, "plane", { origin: d.origin, placement: bearer });
  const github = putKind(f, "github", { origin: d.origin, placement: bearer });
  const send = (ref, target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
  const open = [];
  for (let i = 0; i < 3; i += 1) open.push(send(github, "/hold"));
  await until(() => held.length === 3, "the full github budget held");
  // A plane request still connects and is forwarded, and a long poll can be held.
  const quick = await send(plane, "/x");
  assert.equal(quick.status, 200);
  assert.equal(quick.body.toString(), "ok");
  open.push(send(plane, "/hold"));
  await until(() => held.length === 4, "a held plane request");
  assert.equal(
    (await forwarderRequest(f.socket, { path: "/.vault/tokens" })).status,
    200,
  );
  for (const res of held) res.end("done");
  for (const pending of open) assert.equal((await pending).status, 200);
});

test("a github request ends after kinds.github.requestMs, not requestMs", async (t) => {
  const f = await limited(t, { requestMs: 50, kinds: { github: { requestMs: 400 } } });
  const d = await startDestination(t, (_req, res) => {
    res.writeHead(200);
    const timer = setInterval(() => res.write("."), 20);
    res.once("close", () => clearInterval(timer));
  });
  const ref = putKind(f, "github", { origin: d.origin, placement: bearer });
  const started = Date.now();
  await assert.rejects(
    forwarderRequest(f.socket, {
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    }),
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 350, `took ${elapsed} ms`);
  assert.ok(elapsed < 3000, `took ${elapsed} ms`);
});

test("a response that reflects the raw token of a Basic record answers reflected", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (_req, res) => {
    res.setHeader("X-Echo", "ghp_reflectme");
    res.end("ok");
  });
  const ref = randomUUID();
  f.tokens.put({
    ref,
    kind: "github",
    origin: d.origin,
    placement: { in: "header", name: "authorization", prefix: "Basic " },
    secret: Buffer.from("x-access-token:ghp_reflectme").toString("base64"),
  });
  const answer = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(answer.status, 502);
  assert.equal(answer.headers["agentpier-vault-error"], "reflected");
  assert.equal(answer.body.length, 0);
});

// --- Bounds of kind model-key -----------------------------------------------------

test("model-key records have their own budget and bounds", () => {
  assert.deepEqual(forwarderLimits.kinds["model-key"], {
    maxRequests: 256,
    idleMs: 300_000,
    headersMs: 600_000,
    requestMs: 3_600_000,
    maxBodyBytes: 134_217_728,
  });
});

test("a model-key record survives a 70 s gap and a 125 s head", async (t) => {
  // The real limits, one second scaled to 10 ms.
  const scale = (ms) => ms / 100;
  const own = forwarderLimits.kinds["model-key"];
  const f = await limited(t, {
    idleMs: scale(forwarderLimits.idleMs),
    headersMs: scale(forwarderLimits.headersMs),
    kinds: {
      ...forwarderLimits.kinds,
      "model-key": { ...own, idleMs: scale(own.idleMs), headersMs: scale(own.headersMs) },
    },
  });
  const timers = new Set();
  t.after(() => timers.forEach(clearTimeout));
  const later = (ms, run) => timers.add(setTimeout(run, ms));
  const d = await startDestination(t, (req, res) => {
    const gap = () => {
      res.write("a");
      later(scale(70_000), () => res.end("b"));
    };
    if (req.url === "/gap") {
      res.writeHead(200);
      gap();
    } else {
      later(scale(125_000), () => {
        res.writeHead(200);
        gap();
      });
    }
  });
  const send = (ref, target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
  const plane = putKind(f, "plane", { origin: d.origin, placement: bearer });
  const model = putKind(f, "model-key", { origin: d.origin, placement: bearer });
  // The default bounds cut both: the head after headersMs, the body gap after idleMs.
  const lateHead = await send(plane, "/head");
  assert.equal(lateHead.status, 504);
  assert.equal(vaultError(lateHead), "timeout");
  await assert.rejects(send(plane, "/gap"));
  // The model-key bounds pass both, also in one request.
  const answer = await send(model, "/head");
  assert.equal(answer.status, 200);
  assert.equal(answer.body.toString(), "ab");
});

test("model-key forwards count against their own budget, not the default 32", async (t) => {
  const f = await startForwarder(t);
  const held = [];
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/hold") held.push(res);
    else res.end("ok");
  });
  const model = putKind(f, "model-key", { origin: d.origin, placement: bearer });
  const send = (target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(model) },
    });
  const count = forwarderLimits.maxRequests + 1;
  const open = Array.from({ length: count }, () => send("/hold"));
  await until(() => held.length === count, `${count} held model-key requests`);
  for (const res of held) res.end("done");
  for (const pending of open) assert.equal((await pending).status, 200);
});

// --- Bounds of the service kinds --------------------------------------------------

test("the service kinds have their own budgets", () => {
  assert.equal(forwarderLimits.maxConnections, 864);
  assert.deepEqual({ ...forwarderLimits.kinds["agent-telegram"] }, { maxRequests: 128 });
  assert.equal(forwarderLimits.kinds.deepgram.maxRequests, 32);
  assert.deepEqual(
    { ...forwarderLimits.kinds.brave },
    { maxRequests: 16, headersMs: 30_000, maxBodyBytes: 4_194_304 },
  );
});

test("a full shared budget does not keep an agent bot's request out", async (t) => {
  const f = await limited(t, {
    maxRequests: 1,
    kinds: { "agent-telegram": { maxRequests: 1 } },
  });
  const held = [];
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/hold") held.push(res);
    else res.end("ok");
  });
  const plane = putKind(f, "plane", { origin: d.origin, placement: bearer });
  const bot = putKind(f, "agent-telegram", { origin: d.origin, placement: bearer });
  const send = (ref, target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
  const open = [send(plane, "/hold")];
  await until(() => held.length === 1, "a held plane request");
  assert.equal(vaultError(await send(plane, "/x")), "busy");
  const first = await send(bot, "/x");
  assert.equal(first.status, 200);
  assert.equal(first.body.toString(), "ok");
  open.push(send(bot, "/hold"));
  await until(() => held.length === 2, "a held agent-telegram request");
  const second = await send(bot, "/x");
  assert.equal(second.status, 503);
  assert.equal(vaultError(second), "busy");
  for (const res of held) res.end("done");
  for (const pending of open) assert.equal((await pending).status, 200);
});

test("a brave body over its bound is too-large, a head later than its bound a timeout", async (t) => {
  const own = forwarderLimits.kinds.brave;
  // The real body bound; the head bound scaled to 200 ms.
  const f = await limited(t, {
    kinds: { ...forwarderLimits.kinds, brave: { ...own, headersMs: 200 } },
  });
  const timers = new Set();
  t.after(() => timers.forEach(clearTimeout));
  const d = await startDestination(t, (req, res, entry) => {
    if (req.url === "/late") timers.add(setTimeout(() => res.end("late"), 400));
    else res.end(String(entry.body.length));
  });
  const brave = putKind(f, "brave", { origin: d.origin, placement: bearer });
  const plane = putKind(f, "plane", { origin: d.origin, placement: bearer });
  const upload = (ref, size) =>
    forwarderRequest(f.socket, {
      method: "POST",
      path: "/up",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref), "content-length": String(size) },
      body: Buffer.alloc(size, 1),
    });
  const exact = await upload(brave, own.maxBodyBytes);
  assert.equal(exact.status, 200);
  assert.equal(exact.body.toString(), String(own.maxBodyBytes));
  // Only the head: the forwarder answers on the declared length, before the body.
  const { req, answer } = openRequest(f.socket, {
    path: "/up",
    headers: {
      [VAULT_TOKEN_HEADER]: f.control(brave),
      "content-length": String(own.maxBodyBytes + 1),
    },
  });
  req.on("error", () => {});
  req.flushHeaders();
  const over = await answer;
  req.destroy();
  assert.equal(over.status, 413);
  assert.equal(vaultError(over), "too-large");
  assert.equal(d.requests.length, 1);
  // The default bounds take the same body and wait for the same head.
  assert.equal((await upload(plane, own.maxBodyBytes + 1)).status, 200);
  const send = (ref) =>
    forwarderRequest(f.socket, {
      path: "/late",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
  const late = await send(brave);
  assert.equal(late.status, 504);
  assert.equal(vaultError(late), "timeout");
  const waited = await send(plane);
  assert.equal(waited.status, 200);
  assert.equal(waited.body.toString(), "late");
});
