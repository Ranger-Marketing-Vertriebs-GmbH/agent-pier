import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { BridgeStore } from "../../server/features/device-bridges/bridge-store.js";
import { BridgeHub } from "../../server/features/device-bridges/bridge-hub.js";
import { tokenHash } from "../../server/features/device-bridges/bridge-pairing.js";
import { encodeData } from "../../server/features/device-bridges/protocol/frames.js";
import {
  BRIDGE_MAX_PAYLOAD,
  attachBridgeWebSocket,
} from "../../server/http/bridge-websocket.js";
import { ownSocketPath } from "../../server/http/socket-access.js";
import { manualTimers } from "../helpers/manual-timers.js";
import { until } from "../helpers/live-hub-subscriber.js";

const PING_MS = 30_000;
const token = (n) => `token-${String(n).padStart(37, "0")}`;
const hello = (extra = {}) => ({
  t: "hello",
  protocol: 1,
  hash: "a".repeat(64),
  url: "http://127.0.0.1:4380",
  name: "Laptop",
  os: "darwin",
  arch: "arm64",
  node: "24.22.1",
  autoUpdate: true,
  update: { state: "current" },
  capabilities: {
    android: { adb: { version: "1.0.41", origin: "system" }, problem: null },
  },
  ...extra,
});

// A real HTTP server with the bridge WebSocket, a store with two paired bridges and
// a hub whose ping and hello timers move only with `clock.advance`.
async function hubFixture(t, { helloMs, network } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-hub-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const writes = [];
  const store = new BridgeStore({
    dataDir,
    write: (file, value) => {
      writes.push(value);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value));
    },
  });
  const one = store.create({ name: "One", tokenHash: tokenHash(token(1)), origin: "" });
  const two = store.create({ name: "Two", tokenHash: tokenHash(token(2)), origin: "" });
  const clock = manualTimers();
  const changes = [];
  const logs = [];
  const hub = new BridgeHub({
    store,
    timers: clock.timers,
    changed: () => changes.push(Date.now()),
    pingMs: PING_MS,
    ...(helloMs ? { helloMs } : {}),
    log: (line) => logs.push(line),
  });
  const config = {
    port: 0,
    network: { enabled: !!network },
    networkHosts: new Set(network ?? []),
  };
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const wss = attachBridgeWebSocket(server, {
    bridges: () => ({ store, hub }),
    effective: () => config,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  config.port = server.address().port;
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.terminate();
    hub.close();
    await new Promise((resolve) => wss.close(resolve));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  // A client that keeps every message and its close; `opened` resolves on open.
  const connect = (secret, options = {}) => {
    const ws = new WebSocket(`ws://127.0.0.1:${config.port}/bridge/connect`, {
      headers: secret ? { authorization: `Bearer ${secret}` } : {},
      ...options,
    });
    clients.push(ws);
    const messages = [];
    const client = {
      ws,
      messages,
      closed: new Promise((resolve) => ws.on("close", (code) => resolve(code))),
      opened: new Promise((resolve, reject) => {
        ws.on("open", resolve);
        ws.on("unexpected-response", (_req, res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () =>
            reject(Object.assign(new Error("refused"), { status: res.statusCode, body })),
          );
        });
        ws.on("error", () => {});
      }),
      send: (message) => ws.send(JSON.stringify(message)),
      next: (type) => until(() => messages.some((m) => m.t === type), 3000),
    };
    ws.on("message", (data, binary) => {
      if (!binary) messages.push(JSON.parse(data.toString()));
    });
    return client;
  };
  const greeted = async (secret, extra) => {
    const client = connect(secret);
    await client.opened;
    client.send(hello(extra));
    await client.next("welcome");
    return client;
  };
  return {
    store,
    hub,
    clock,
    changes,
    logs,
    writes,
    connect,
    greeted,
    one,
    two,
    config,
    wss,
  };
}

test("a hello is welcomed and the bridge is listed online with what it said", async (t) => {
  const { hub, greeted, one, two, changes } = await hubFixture(t);
  const events = [];
  hub.onConnection((id, connection) => events.push([id, !!connection]));
  assert.equal(hub.online(one.id), false);
  const client = await greeted(token(1));
  assert.deepEqual(client.messages, [{ t: "welcome", bridgeId: one.id, protocol: 1 }]);
  assert.equal(hub.online(one.id), true);
  assert.equal(hub.online(two.id), false);
  assert.deepEqual(events, [[one.id, true]]);
  assert.ok(changes.length >= 1);
  const connection = hub.connection(one.id);
  assert.equal(connection.supported, true);
  assert.equal(connection.hello.hash, "a".repeat(64));
  const [view] = hub.view().filter((bridge) => bridge.id === one.id);
  assert.deepEqual(view, {
    id: one.id,
    name: "One",
    online: true,
    createdAt: one.createdAt,
    lastSeenAt: view.lastSeenAt,
    os: "darwin",
    arch: "arm64",
    node: "24.22.1",
    protocol: { major: 1, supported: true, outdated: false },
    capabilities: {
      android: { adb: { version: "1.0.41", origin: "system" }, problem: null },
      // A bridge that reports no iOS (this one said nothing of it).
      "ios-simulator": null,
      "ios-device": null,
    },
    autoUpdate: true,
    // Without a build to compare with (no target), the state is unknown.
    update: {
      state: null,
      hash: "a".repeat(64),
      target: null,
      failedHash: null,
      problem: null,
      probation: false,
      node: "24.22.1",
      // A bridge on a Node not its own is never asked to update Node.
      nodeTarget: null,
      failedNode: null,
      nodeRefused: null,
    },
    // No phone found yet.
    found: [],
    simulators: [],
    iphones: [],
  });
  assert.equal(typeof view.lastSeenAt, "number");
  // A hello sent as a request is answered with the welcome's fields.
  const other = await hubFixture(t);
  const asked = other.connect(token(2));
  await asked.opened;
  asked.send({ ...hello(), id: 7 });
  await asked.next("answer");
  assert.deepEqual(asked.messages, [
    { t: "answer", id: 7, bridgeId: other.two.id, protocol: 1 },
  ]);
});

test("a second connection with the same token closes the first with 4001", async (t) => {
  const { hub, greeted, one } = await hubFixture(t);
  const events = [];
  hub.onConnection((id, connection) => events.push([id, !!connection]));
  const first = await greeted(token(1));
  const firstMux = hub.connection(one.id).mux;
  const second = await greeted(token(1));
  assert.equal(await first.closed, 4001);
  assert.equal(firstMux.closed, true);
  assert.equal(hub.online(one.id), true);
  assert.notEqual(hub.connection(one.id).mux, firstMux);
  assert.equal(second.ws.readyState, WebSocket.OPEN);
  assert.deepEqual(events, [
    [one.id, true],
    [one.id, false],
    [one.id, true],
  ]);
});

test("no pong within one ping interval terminates the socket and the bridge goes offline", async (t) => {
  const { hub, clock, connect, one } = await hubFixture(t);
  const client = connect(token(1), { autoPong: false });
  await client.opened;
  client.send(hello());
  await client.next("welcome");
  const mux = hub.connection(one.id).mux;
  const pinged = new Promise((resolve) => client.ws.once("ping", resolve));
  await clock.advance(PING_MS);
  await pinged;
  assert.equal(hub.online(one.id), true);
  await clock.advance(PING_MS);
  assert.equal(hub.online(one.id), false);
  assert.equal(await client.closed, 1006);
  // Whatever waited on the link fails as offline.
  await assert.rejects(mux.request({ t: "phones", list: [] }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
});

test("a client that answers pings stays online", async (t) => {
  const { hub, clock, greeted, one } = await hubFixture(t);
  const client = await greeted(token(1));
  for (let n = 0; n < 3; n++) {
    const ponged = new Promise((resolve) =>
      client.ws.once("ping", () => setTimeout(resolve, 50)),
    );
    await clock.advance(PING_MS);
    await ponged;
  }
  await clock.advance(PING_MS);
  assert.equal(hub.online(one.id), true);
});

test("a socket without hello in 10 s closes with 4400", async (t) => {
  const { hub, clock, connect, one, changes } = await hubFixture(t);
  const client = connect(token(1));
  await client.opened;
  await clock.advance(9_999);
  assert.equal(client.ws.readyState, WebSocket.OPEN);
  await clock.advance(1);
  assert.equal(await client.closed, 4400);
  assert.equal(hub.online(one.id), false);
  assert.ok(changes.length >= 1);
});

test("a frame that breaks the protocol closes with 4400", async (t) => {
  const { greeted, hub, one } = await hubFixture(t);
  for (const bad of [
    (ws) => ws.send("not json"),
    (ws) => ws.send(JSON.stringify({ t: "launch-missiles" })),
    (ws) => ws.send(encodeData(3, 0, Buffer.from("x"))),
    (ws) => ws.send(Buffer.alloc(3)),
  ]) {
    const client = await greeted(token(1));
    bad(client.ws);
    assert.equal(await client.closed, 4400);
    assert.equal(hub.online(one.id), false);
  }
});

test("a frame over the largest the protocol allows is refused by the socket", async (t) => {
  const { greeted, hub, one } = await hubFixture(t);
  assert.equal(BRIDGE_MAX_PAYLOAD, 65541);
  const client = await greeted(token(1));
  client.ws.send(Buffer.alloc(BRIDGE_MAX_PAYLOAD + 1));
  assert.equal(await client.closed, 1009);
  await until(() => !hub.online(one.id));
});

test("a second hello closes with 4400", async (t) => {
  const { greeted } = await hubFixture(t);
  const client = await greeted(token(1));
  client.send(hello());
  assert.equal(await client.closed, 4400);
});

test("a client with protocol major 0 stays connected and is listed as outdated", async (t) => {
  const { hub, greeted, one } = await hubFixture(t);
  const client = await greeted(token(1), { protocol: 0 });
  assert.equal(client.ws.readyState, WebSocket.OPEN);
  assert.equal(hub.online(one.id), true);
  assert.equal(hub.connection(one.id).supported, false);
  const view = hub.view().find((bridge) => bridge.id === one.id);
  assert.deepEqual(view.protocol, { major: 0, supported: false, outdated: true });
});

test("disconnect(id, 4003) closes with 4003 and fails the link as unpaired", async (t) => {
  const { hub, greeted, one } = await hubFixture(t);
  const client = await greeted(token(1));
  const { mux } = hub.connection(one.id);
  const pending = mux.request({ t: "phones", list: [] });
  hub.disconnect(one.id, 4003);
  await assert.rejects(pending, {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_UNPAIRED",
  });
  assert.equal(await client.closed, 4003);
  assert.equal(hub.online(one.id), false);
});

test("close() ends every link with 1001", async (t) => {
  const { hub, greeted } = await hubFixture(t);
  const a = await greeted(token(1));
  const b = await greeted(token(2));
  hub.close();
  assert.deepEqual(await Promise.all([a.closed, b.closed]), [1001, 1001]);
});

test("an unknown token gets 401 before the upgrade, and nothing is written to the store", async (t) => {
  const { connect, writes } = await hubFixture(t);
  writes.length = 0;
  for (const secret of [null, token(9)]) {
    const client = connect(secret);
    await assert.rejects(client.opened, {
      status: 401,
      body: "DEVICE_BRIDGE_UNAUTHORIZED",
    });
  }
  // A browser or Funnel is refused before the token is looked at.
  for (const headers of [
    { origin: "http://evil.example" },
    { "tailscale-funnel-request": "?1" },
  ]) {
    const client = connect(token(1), {
      headers: { authorization: `Bearer ${token(1)}`, ...headers },
    });
    await assert.rejects(client.opened, { status: 403, body: "DEVICE_BRIDGE_FORBIDDEN" });
  }
  assert.deepEqual(writes, []);
});

test("the terminal attacher leaves /bridge/connect to its own handler", () => {
  assert.equal(ownSocketPath("/bridge/connect"), true);
  assert.equal(ownSocketPath("/bridge/connect/x"), false);
  assert.equal(ownSocketPath("/api/bridge/connect"), false);
});

test("a peer that never answers the close frame is terminated, so a shutdown ends", async (t) => {
  const { hub, greeted, wss, one } = await hubFixture(t);
  const client = await greeted(token(1));
  const [socket] = [...wss.clients];
  // A laptop that went to sleep: it reads nothing more, so it never answers.
  client.ws._socket.pause();
  const started = Date.now();
  const serverClosed = new Promise((resolve) => socket.once("close", resolve));
  hub.close();
  assert.equal(hub.online(one.id), false);
  await serverClosed;
  const took = Date.now() - started;
  assert.ok(took >= 900 && took < 3000, `${took} ms`);
  // With no client left, the socket server closes at once.
  await new Promise((resolve) => wss.close(resolve));
});

test("the end of a link notes the last contact although a write was made just before", async (t) => {
  const { hub, greeted, one, store } = await hubFixture(t);
  const client = await greeted(token(1));
  const first = store.get(one.id).lastSeenAt;
  await new Promise((resolve) => setTimeout(resolve, 20));
  client.ws.terminate();
  await until(() => !hub.online(one.id));
  assert.ok(store.get(one.id).lastSeenAt > first);
});

test("a plain ws:// link over a configured network host is accepted with that origin", async (t) => {
  const { hub, connect, config, one } = await hubFixture(t, { network: [] });
  const host = `bridge-host.lan:${config.port}`;
  config.networkHosts.add(host);
  const client = connect(token(1), {
    headers: { authorization: `Bearer ${token(1)}`, host },
  });
  await client.opened;
  client.send(hello());
  await client.next("welcome");
  assert.equal(hub.connection(one.id).origin, `http://${host}`);
  // A host the network mode does not list is refused.
  const stray = connect(token(1), {
    headers: {
      authorization: `Bearer ${token(1)}`,
      host: `elsewhere.lan:${config.port}`,
    },
  });
  await assert.rejects(stray.opened, { status: 403, body: "DEVICE_BRIDGE_FORBIDDEN" });
});

test("the client's own ping request is answered", async (t) => {
  const f = await hubFixture(t);
  const client = await f.greeted(token(1));
  client.send({ t: "ping", id: 7 });
  await until(() => client.messages.some((m) => m.t === "answer" && m.id === 7), 3000);
  assert.deepEqual(
    client.messages.find((m) => m.id === 7),
    { t: "answer", id: 7 },
  );
});
