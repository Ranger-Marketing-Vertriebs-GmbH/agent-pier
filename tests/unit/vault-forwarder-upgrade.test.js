import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import net from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { VAULT_TOKEN_HEADER } from "../../server/features/ssh/vault-token-wire.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import { upgradeLimits } from "../../vault/forwarder-upgrade.mjs";
import {
  startDestination,
  startForwarder,
  startWebSocketDestination,
} from "../helpers/vault-forwarder-fixture.js";

const SECRET = "spoken-words-for-a-test";
const placements = {
  deepgram: { in: "header", name: "authorization", prefix: "Token " },
  brave: { in: "header", name: "x-subscription-token", prefix: "" },
};

function put(f, origin, kind = "deepgram") {
  const ref = randomUUID();
  f.tokens.put({ ref, kind, origin, placement: placements[kind], secret: SECRET });
  return ref;
}

// The forwarder's limits with deepgram's upgrade bounds changed.
function withUpgrade(changes) {
  const deepgram = forwarderLimits.kinds.deepgram;
  return {
    ...forwarderLimits,
    kinds: {
      ...forwarderLimits.kinds,
      deepgram: { ...deepgram, upgrade: { ...upgradeLimits, ...changes } },
    },
  };
}

const acceptFor = (key) =>
  createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");

// A WebSocket client on the forwarder socket; `closed` resolves with the close code.
function connect(f, ref, target = "/v1/listen") {
  const ws = new WebSocket(`ws+unix:${f.socket}:${target}`, {
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    perMessageDeflate: false,
  });
  ws.on("error", () => {});
  ws.closed = new Promise((resolve) => ws.once("close", (code) => resolve(code)));
  return ws;
}

function readBody(res) {
  return new Promise((resolve) => {
    const chunks = [];
    res.on("data", (chunk) => chunks.push(chunk));
    res.on("error", () => resolve(Buffer.concat(chunks)));
    res.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

// Resolves once open, with the 101's headers; rejects on any other answer.
function opened(ws) {
  return new Promise((resolve, reject) => {
    let headers = null;
    ws.once("upgrade", (res) => (headers = res.headers));
    ws.once("open", () => resolve(headers));
    ws.once("unexpected-response", (req, res) => {
      req.destroy();
      reject(new Error(`answered ${res.statusCode}`));
    });
    ws.once("close", () => reject(new Error("closed before open")));
  });
}

// Resolves with the non-101 answer the client got.
function answered(ws) {
  return new Promise((resolve, reject) => {
    ws.once("open", () => reject(new Error("opened")));
    ws.once("close", () => reject(new Error("closed without an answer")));
    ws.once("unexpected-response", async (req, res) => {
      const body = await readBody(res);
      req.destroy();
      resolve({ status: res.statusCode, headers: res.headers, body });
    });
  });
}

const nextMessage = (ws) =>
  new Promise((resolve) =>
    ws.once("message", (data, isBinary) => resolve({ data, isBinary })),
  );

// Sends `text` as it is and returns everything the forwarder answers until it closes;
// with `once`, the first chunk of the answer, closing the connection.
function raw(socket, text, { once = false } = {}) {
  return new Promise((resolve, reject) => {
    const client = net.connect(socket);
    let answer = "";
    client.on("data", (chunk) => {
      answer += chunk;
      if (once) client.destroy();
    });
    client.on("error", reject);
    client.on("close", () => resolve(answer));
    client.write(text);
  });
}

function upgradeHead(f, ref, changes = {}) {
  const fields = {
    method: "GET",
    upgrade: "websocket",
    version: "13",
    key: randomBytes(16).toString("base64"),
    target: "/v1/listen",
    ...changes,
  };
  return (
    `${fields.method} ${fields.target} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\n` +
    `Upgrade: ${fields.upgrade}\r\nSec-WebSocket-Version: ${fields.version}\r\n` +
    `Sec-WebSocket-Key: ${fields.key}\r\n` +
    (ref === null ? "" : `${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n`) +
    "\r\n"
  );
}

async function eventually(check, ms = 2000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("condition not met in time");
    await delay(10);
  }
}

// Opens a socket, retrying while the budget is still busy.
async function openWhenFree(f, ref) {
  for (let i = 0; i < 100; i += 1) {
    const ws = connect(f, ref);
    try {
      await opened(ws);
      return ws;
    } catch (error) {
      if (!/answered 503/.test(error.message)) throw error;
      await delay(20);
    }
  }
  throw new Error("the budget was not freed");
}

// An answer from the destination, written raw (latin1) instead of the WebSocket
// server's.
function rawAnswer(text) {
  return (req, socket) =>
    socket.end(Buffer.from(typeof text === "function" ? text(req) : text, "latin1"));
}

const switching = (req, extra = "") =>
  "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
  `Sec-WebSocket-Accept: ${acceptFor(req.headers["sec-websocket-key"])}\r\n${extra}\r\n`;

// A loopback TCP server that accepts and never answers; `sockets` are its connections.
async function startSilent(t) {
  const sockets = [];
  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    // Read and drop, so that the other side going away closes the socket.
    socket.resume();
    sockets.push(socket);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, sockets };
}

test("messages pass both ways and the key is added at the handshake only", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t);
  const ref = put(f, d.origin);
  const ws = connect(f, ref, "/v1/listen?model=nova-3");
  const headers = await opened(ws);
  assert.equal(d.handshakes.length, 1);
  assert.equal(d.handshakes[0].url, "/v1/listen?model=nova-3");
  assert.equal(d.handshakes[0].headers.authorization, "Token spoken-words-for-a-test");
  assert.equal(d.handshakes[0].headers["agentpier-vault-token"], undefined);
  assert.ok(!JSON.stringify(headers).includes(SECRET));
  ws.send("hello there");
  const text = await nextMessage(ws);
  assert.equal(text.isBinary, false);
  assert.equal(text.data.toString(), "hello there");
  ws.send(Buffer.from([0, 1, 2, 255]));
  const binary = await nextMessage(ws);
  assert.equal(binary.isBinary, true);
  assert.deepEqual([...binary.data], [0, 1, 2, 255]);
  ws.close(1000);
  assert.equal(await ws.closed, 1000);
});

test("bytes sent with the request head reach upstream", async (t) => {
  const f = await startForwarder(t);
  const received = [];
  const d = await startWebSocketDestination(t, {
    onConnection: (ws) => ws.on("message", (data) => received.push(data.toString())),
  });
  const ref = put(f, d.origin);
  // A masked text frame with a zero mask, sent in the same write as the head.
  const payload = Buffer.from("early");
  const frame = Buffer.concat([
    Buffer.from([0x81, 0x80 | payload.length, 0, 0, 0, 0]),
    payload,
  ]);
  const client = net.connect(f.socket);
  client.on("error", () => {});
  t.after(() => client.destroy());
  let answer = "";
  client.on("data", (chunk) => (answer += chunk.toString("latin1")));
  client.write(Buffer.concat([Buffer.from(upgradeHead(f, ref)), frame]));
  await eventually(() => received.length === 1);
  assert.deepEqual(received, ["early"]);
  assert.match(answer, /^HTTP\/1\.1 101 /);
});

test("not GET, no Upgrade: websocket, version other than 13 or a key that is not 24 characters: 400 bad-request", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t);
  const ref = put(f, d.origin);
  const heads = [
    upgradeHead(f, ref, { method: "POST" }),
    upgradeHead(f, ref, { upgrade: "h2c" }),
    upgradeHead(f, ref, { version: "8" }),
    upgradeHead(f, ref, { key: "c2hvcnQ=" }),
    upgradeHead(f, ref, { key: `${"A".repeat(23)}=` }),
  ];
  for (const head of heads) {
    const answer = await raw(f.socket, head);
    assert.match(answer, /^HTTP\/1\.1 400 /, head);
    assert.match(answer, /agentpier-vault-error: bad-request/i);
  }
  // Any case of the Upgrade value is accepted.
  const answer = await raw(f.socket, upgradeHead(f, ref, { upgrade: "WebSocket" }), {
    once: true,
  });
  assert.match(answer, /^HTTP\/1\.1 101 /);
  assert.equal(d.handshakes.length, 1);
});

test("an unknown ref is 404 unknown-token", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t);
  const answer = await answered(connect(f, randomUUID()));
  assert.equal(answer.status, 404);
  assert.equal(answer.headers["agentpier-vault-error"], "unknown-token");
  assert.equal(d.handshakes.length, 0);
});

test("a kind without an upgrade budget is 400 bad-request", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t);
  const ref = put(f, d.origin, "brave");
  const answer = await answered(connect(f, ref));
  assert.equal(answer.status, 400);
  assert.equal(answer.headers["agentpier-vault-error"], "bad-request");
  assert.equal(d.handshakes.length, 0);
});

test("mcp-header refs, one or several, are 400 bad-request; a list with an unknown ref 404", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t);
  const mcp = (name) => {
    const ref = randomUUID();
    const placement = { in: "header", name, prefix: "" };
    f.tokens.put({
      ref,
      kind: "mcp-header",
      origin: d.origin,
      placement,
      secret: SECRET,
    });
    return ref;
  };
  const a = mcp("x-alpha");
  const b = mcp("x-beta");
  for (const [value, status, code] of [
    [a, 400, "bad-request"],
    [`${a},${b}`, 400, "bad-request"],
    [`${a},${a}`, 400, "bad-request"],
    [`${a},${randomUUID()}`, 404, "unknown-token"],
  ]) {
    const answer = await answered(connect(f, value));
    assert.equal(answer.status, status, value);
    assert.equal(answer.headers["agentpier-vault-error"], code, value);
  }
  assert.equal(d.handshakes.length, 0);
});

test("no upgrade for an oauth record", async (t) => {
  // Even with an upgrade budget given to the kind, nothing is opened or renewed.
  const f = await startForwarder(t, {
    limits: {
      ...forwarderLimits,
      kinds: {
        ...forwarderLimits.kinds,
        oauth: { ...forwarderLimits.kinds.oauth, upgrade: upgradeLimits },
      },
    },
  });
  const d = await startWebSocketDestination(t);
  const endpoint = await startDestination(t);
  const ref = randomUUID();
  f.tokens.put({
    ref,
    kind: "oauth",
    origin: d.origin,
    tokenEndpoint: `${endpoint.origin}/oauth/token`,
    clientId: "agentpier-test-client",
    access: "plain-words-first-access",
    refresh: "plain-words-first-renewal",
    expiresAt: Date.now() + 30_000,
  });
  const answer = await answered(connect(f, ref));
  assert.equal(answer.status, 400);
  assert.equal(answer.headers["agentpier-vault-error"], "bad-request");
  assert.equal(d.handshakes.length, 0);
  assert.equal(endpoint.requests.length, 0);
});

test("a refusal carries AgentPier-Vault-Error, an empty body and Connection: close", async (t) => {
  const f = await startForwarder(t);
  const answer = await raw(f.socket, upgradeHead(f, randomUUID()));
  const [head, body] = answer.split("\r\n\r\n");
  const lines = head.split("\r\n");
  assert.equal(lines[0], "HTTP/1.1 404 Not Found");
  assert.deepEqual(lines.slice(1).sort(), [
    "AgentPier-Vault-Error: unknown-token",
    "Connection: close",
    "Content-Length: 0",
  ]);
  assert.equal(body, "");
});

test("a wrong Sec-WebSocket-Accept from upstream is 502 unreachable", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${acceptFor("not the key")}\r\n\r\n`,
    ),
  });
  const ref = put(f, d.origin);
  const answer = await answered(connect(f, ref));
  assert.equal(answer.status, 502);
  assert.equal(answer.headers["agentpier-vault-error"], "unreachable");
});

test("an answer header that repeats the key is 502 reflected", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer(
      (req) =>
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${acceptFor(req.headers["sec-websocket-key"])}\r\n` +
        `X-Echo: ${req.headers.authorization}\r\n\r\n`,
    ),
  });
  const ref = put(f, d.origin);
  const answer = await answered(connect(f, ref));
  assert.equal(answer.status, 502);
  assert.equal(answer.headers["agentpier-vault-error"], "reflected");
  assert.ok(!answer.body.toString().includes(SECRET));
  // A non-101 answer, in a header and in its body.
  const inHeader = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer(
      (req) =>
        `HTTP/1.1 400 Bad Request\r\nX-Echo: ${req.headers.authorization}\r\n` +
        "Content-Length: 0\r\n\r\n",
    ),
  });
  const inBody = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer((req) => {
      const body = `you sent ${req.headers.authorization}`;
      return `HTTP/1.1 400 Bad Request\r\nContent-Length: ${body.length}\r\n\r\n${body}`;
    }),
  });
  for (const origin of [inHeader.origin, inBody.origin]) {
    const refused = await answered(connect(f, put(f, origin)));
    assert.equal(refused.status, 502);
    assert.equal(refused.headers["agentpier-vault-error"], "reflected");
    assert.equal(refused.body.length, 0);
  }
});

test("a 101 without Upgrade: websocket is 502 unreachable", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer((req) =>
      switching(req).replace("Upgrade: websocket", "Upgrade: other"),
    ),
  });
  const answer = await answered(connect(f, put(f, d.origin)));
  assert.equal(answer.status, 502);
  assert.equal(answer.headers["agentpier-vault-error"], "unreachable");
});

test("bytes that arrive together with the 101 head reach the client", async (t) => {
  const f = await startForwarder(t);
  // An unmasked text frame from the server, in the same write as the 101.
  const frame = Buffer.concat([Buffer.from([0x81, 2]), Buffer.from("hi")]);
  const d = await startWebSocketDestination(t, {
    handleUpgrade: (req, socket) =>
      socket.write(Buffer.concat([Buffer.from(switching(req), "latin1"), frame])),
  });
  const ws = connect(f, put(f, d.origin));
  const message = nextMessage(ws);
  await opened(ws);
  assert.equal((await message).data.toString(), "hi");
  ws.terminate();
});

test("a target that upstreamPath refuses is 400 bad-request", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t);
  const answer = await raw(
    f.socket,
    upgradeHead(f, put(f, d.origin), { target: "/v1/listen#x" }),
  );
  assert.match(answer, /^HTTP\/1\.1 400 /);
  assert.match(answer, /agentpier-vault-error: bad-request/i);
  assert.equal(d.handshakes.length, 0);
});

test("bytes appended to the upgrade head do not reach an upstream that answers non-101", async (t) => {
  const f = await startForwarder(t);
  const seen = [];
  const d = await startWebSocketDestination(t, {
    handleUpgrade: (_req, socket, head) => {
      seen.push(head.length);
      socket.on("data", (chunk) => seen.push(chunk.length));
      setTimeout(
        () => socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n"),
        100,
      );
    },
  });
  const frame = Buffer.from([0x81, 0x85, 0, 0, 0, 0, ...Buffer.from("early")]);
  const answer = await new Promise((resolve, reject) => {
    const client = net.connect(f.socket);
    let text = "";
    client.on("data", (chunk) => (text += chunk));
    client.on("error", reject);
    client.on("close", () => resolve(text));
    client.write(Buffer.concat([Buffer.from(upgradeHead(f, put(f, d.origin))), frame]));
  });
  assert.match(answer, /^HTTP\/1\.1 401 /);
  assert.equal(d.handshakes.length, 1);
  assert.deepEqual(seen, [0]);
});

test("header bytes pass unchanged (latin1)", async (t) => {
  const f = await startForwarder(t);
  const denied = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer(
      "HTTP/1.1 401 Unauthorized\r\nX-Note: caf\u00e9\r\nContent-Length: 0\r\n\r\n",
    ),
  });
  const accepted = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer((req) => switching(req, "X-Note: caf\u00e9\r\n")),
  });
  const answer = await answered(connect(f, put(f, denied.origin)));
  assert.equal(answer.headers["x-note"], "caf\u00e9");
  const ws = connect(f, put(f, accepted.origin));
  const headers = await opened(ws);
  assert.equal(headers["x-note"], "caf\u00e9");
  ws.terminate();
});

test("a 401 handshake reaches the client as unexpected-response with its status and body", async (t) => {
  const f = await startForwarder(t);
  const body = JSON.stringify({ err_code: "INVALID_AUTH" });
  const d = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer(
      "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\n" +
        `Content-Length: ${body.length}\r\n\r\n${body}`,
    ),
  });
  const ref = put(f, d.origin);
  const answer = await answered(connect(f, ref));
  assert.equal(answer.status, 401);
  assert.equal(answer.headers["content-type"], "application/json");
  assert.equal(answer.headers.connection, "close");
  assert.equal(answer.headers["agentpier-vault-error"], undefined);
  assert.equal(answer.body.toString(), body);
});

test("a non-101 body is cut at maxAnswerBytes", async (t) => {
  const f = await startForwarder(t);
  const size = upgradeLimits.maxAnswerBytes * 3;
  const d = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer(
      `HTTP/1.1 429 Too Many Requests\r\nContent-Length: ${size}\r\n\r\n${"x".repeat(size)}`,
    ),
  });
  const ref = put(f, d.origin);
  const answer = await answered(connect(f, ref));
  assert.equal(answer.status, 429);
  assert.equal(answer.body.length, upgradeLimits.maxAnswerBytes);
  assert.equal(answer.headers["content-length"], String(upgradeLimits.maxAnswerBytes));
});

test("the socket beyond maxUpgrades is 503 busy, and a closed socket frees its place", async (t) => {
  const f = await startForwarder(t, { limits: withUpgrade({ maxUpgrades: 2 }) });
  const d = await startWebSocketDestination(t);
  const denied = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n"),
  });
  const wrong = await startWebSocketDestination(t, {
    handleUpgrade: rawAnswer(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${acceptFor("not the key")}\r\n\r\n`,
    ),
  });
  const ref = put(f, d.origin);
  // Non-101 answers and refused handshakes give their place back.
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await answered(connect(f, put(f, denied.origin)))).status, 401);
    assert.equal((await answered(connect(f, put(f, wrong.origin)))).status, 502);
  }
  const first = await openWhenFree(f, ref);
  const second = await openWhenFree(f, ref);
  const third = await answered(connect(f, ref));
  assert.equal(third.status, 503);
  assert.equal(third.headers["agentpier-vault-error"], "busy");
  assert.equal(d.handshakes.length, 2);
  first.close(1000);
  await first.closed;
  const again = await openWhenFree(f, ref);
  again.terminate();
  second.terminate();
});

test("idle and total bounds destroy both sockets; the client sees 1006", async (t) => {
  const f = await startForwarder(t, {
    limits: withUpgrade({ idleMs: 100, socketMs: 300, maxUpgrades: 1 }),
  });
  const d = await startWebSocketDestination(t);
  const ref = put(f, d.origin);

  const idle = await openWhenFree(f, ref);
  let started = Date.now();
  assert.equal(await idle.closed, 1006);
  let took = Date.now() - started;
  assert.ok(took >= 80 && took < 1000, `idle took ${took} ms`);
  await eventually(() => d.sockets[0].readyState === WebSocket.CLOSED);

  // Each bound gave the one place back.
  const busy = await openWhenFree(f, ref);
  started = Date.now();
  const ticker = setInterval(() => busy.send("tick"), 30);
  t.after(() => clearInterval(ticker));
  assert.equal(await busy.closed, 1006);
  clearInterval(ticker);
  took = Date.now() - started;
  assert.ok(took >= 250 && took < 1000, `total took ${took} ms`);
  await eventually(() => d.sockets[1].readyState === WebSocket.CLOSED);
  const last = await openWhenFree(f, ref);
  last.terminate();
});

test("more than maxBytes in one direction destroys both sockets", async (t) => {
  const f = await startForwarder(t, {
    limits: withUpgrade({ maxBytes: 1024, maxUpgrades: 1 }),
  });
  const received = [];
  const d = await startWebSocketDestination(t, {
    onConnection: (ws) =>
      ws.on("message", (data) => {
        received.push(data.length);
        if (data.toString() === "send big") ws.send(Buffer.alloc(2048));
      }),
  });
  const ref = put(f, d.origin);

  const up = await openWhenFree(f, ref);
  up.send(Buffer.alloc(2048));
  assert.equal(await up.closed, 1006);
  await eventually(() => d.sockets[0].readyState === WebSocket.CLOSED);

  const down = await openWhenFree(f, ref);
  const messages = [];
  down.on("message", (data) => messages.push(data.length));
  down.send("send big");
  assert.equal(await down.closed, 1006);
  await eventually(() => d.sockets[1].readyState === WebSocket.CLOSED);
  assert.deepEqual(received, [8]);
  assert.deepEqual(messages, []);
  const last = await openWhenFree(f, ref);
  last.terminate();
});

test("failures before the 101 give the place back", async (t) => {
  const f = await startForwarder(t, {
    limits: withUpgrade({ headMs: 200, maxUpgrades: 1 }),
  });
  const d = await startWebSocketDestination(t);
  const ref = put(f, d.origin);
  const silent = await startSilent(t);
  const timedOut = await answered(connect(f, put(f, silent.origin)));
  assert.equal(timedOut.status, 504);
  assert.equal(timedOut.headers["agentpier-vault-error"], "timeout");
  (await openWhenFree(f, ref)).terminate();

  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const closedPort = `http://127.0.0.1:${probe.address().port}`;
  await new Promise((resolve) => probe.close(resolve));
  const unreachable = await answered(connect(f, put(f, closedPort)));
  assert.equal(unreachable.status, 502);
  assert.equal(unreachable.headers["agentpier-vault-error"], "unreachable");
  (await openWhenFree(f, ref)).terminate();
});

test("a client that leaves before the 101 ends the upstream and frees the place", async (t) => {
  // headMs stays 10 s: only the client leaving can end the socket in time.
  const f = await startForwarder(t, { limits: withUpgrade({ maxUpgrades: 1 }) });
  const d = await startWebSocketDestination(t);
  const silent = await startSilent(t);
  const client = net.connect(f.socket);
  client.on("error", () => {});
  client.write(upgradeHead(f, put(f, silent.origin)));
  await eventually(() => silent.sockets.length === 1);
  client.destroy();
  await eventually(() => silent.sockets[0].destroyed);
  (await openWhenFree(f, put(f, d.origin))).terminate();
});

test("either side going away destroys the other", async (t) => {
  const f = await startForwarder(t, { limits: withUpgrade({ maxUpgrades: 1 }) });
  const d = await startWebSocketDestination(t);
  const ref = put(f, d.origin);

  const client = await openWhenFree(f, ref);
  client.terminate();
  await eventually(() => d.sockets[0].readyState === WebSocket.CLOSED);

  const other = await openWhenFree(f, ref);
  d.sockets[1].terminate();
  assert.equal(await other.closed, 1006);

  // Both ends released the one place.
  const last = await openWhenFree(f, ref);
  last.close(1000);
  await last.closed;
});

test("a slow reader pauses the sender", async (t) => {
  const f = await startForwarder(t);
  let received = 0;
  let server = null;
  const d = await startWebSocketDestination(t, {
    onConnection: (ws) => {
      server = ws;
      ws.pause();
      ws.on("message", (data) => (received += data.length));
    },
  });
  const ref = put(f, d.origin);
  const ws = connect(f, ref);
  await opened(ws);
  await eventually(() => server !== null);
  const chunk = Buffer.alloc(1_048_576);
  const total = 32 * chunk.length;
  for (let i = 0; i < 32; i += 1) ws.send(chunk);
  await delay(300);
  // What left the client sits in kernel buffers and the vault: bounded, far below total.
  const inFlight = total - ws.bufferedAmount;
  assert.ok(inFlight < 16 * chunk.length, `in flight ${inFlight}`);
  assert.equal(received, 0);
  server.resume();
  await eventually(() => received === total, 10_000);
  await eventually(() => ws.bufferedAmount === 0);
  ws.close(1000);
  await ws.closed;
});

test("an upgrade writes no audit line and logs no target", async (t) => {
  const f = await startForwarder(t);
  const d = await startWebSocketDestination(t);
  const ref = put(f, d.origin);
  const ws = connect(f, ref, "/v1/listen?model=nova-3");
  await opened(ws);
  ws.send("hello");
  await nextMessage(ws);
  ws.close(1000);
  await ws.closed;
  await answered(connect(f, randomUUID()));
  await answered(connect(f, put(f, d.origin, "brave")));
  assert.deepEqual(f.auditLines(), []);
  for (const line of f.logLines) {
    assert.ok(!line.includes(SECRET), line);
    assert.ok(!line.includes("/v1/listen"), line);
    assert.ok(!line.includes("nova-3"), line);
    assert.ok(!line.includes("127.0.0.1"), line);
    assert.ok(!line.includes(`:${d.port}`), line);
  }
  assert.ok(f.logLines.some((line) => line.includes("unknown-token")));
});

test("bytes held before the 101 pause the client past the hold limit and pass on in order", async (t) => {
  const f = await startForwarder(t);
  const received = [];
  const d = await startWebSocketDestination(t, {
    handleUpgrade: (req, socket, head) => {
      received.push(head);
      socket.on("data", (chunk) => received.push(chunk));
      // A slow 101: the client's later chunks are held meanwhile.
      setTimeout(() => socket.write(switching(req), "latin1"), 300);
    },
  });
  const small = Buffer.alloc(1000, 1);
  // Larger than the kernel's socket buffers, so a paused client keeps bytes unsent.
  const large = Buffer.alloc(upgradeLimits.maxAnswerBytes * 16, 2);
  const after = Buffer.alloc(500, 3);
  const client = net.connect(f.socket);
  client.on("error", () => {});
  t.after(() => client.destroy());
  let answer = "";
  client.on("data", (chunk) => (answer += chunk.toString("latin1")));
  client.write(upgradeHead(f, put(f, d.origin)));
  await eventually(() => received.length > 0);
  client.write(small);
  client.write(large);
  await delay(150);
  assert.equal(answer, "");
  assert.ok(client.writableLength > 0, "the client was not paused");
  await eventually(() => /^HTTP\/1\.1 101 /.test(answer), 5000);
  // The client was resumed: what it sends after the 101 follows the held bytes.
  client.write(after);
  const total = small.length + large.length + after.length;
  await eventually(() => Buffer.concat(received).length === total, 5000);
  assert.deepEqual(Buffer.concat(received), Buffer.concat([small, large, after]));
});

test("a client that sent more than the hold limit still reads the refusal", async (t) => {
  const f = await startForwarder(t, { limits: withUpgrade({ headMs: 200 }) });
  const silent = await startSilent(t);
  const answer = await new Promise((resolve) => {
    const client = net.connect(f.socket);
    let text = "";
    client.on("data", (chunk) => (text += chunk.toString("latin1")));
    client.on("error", () => {});
    client.on("close", () => resolve(text));
    client.write(upgradeHead(f, put(f, silent.origin)));
    // Far more than the hold limit, still being written when the refusal goes out.
    const chunk = Buffer.alloc(65_536);
    let left = 64;
    const more = () => {
      while (left > 0) {
        left -= 1;
        if (!client.write(chunk)) return client.once("drain", more);
      }
    };
    more();
  });
  assert.match(answer, /^HTTP\/1\.1 504 /);
  assert.match(answer, /agentpier-vault-error: timeout/i);
});
