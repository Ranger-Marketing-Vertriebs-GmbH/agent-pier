import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { BridgeStore } from "../../server/features/device-bridges/bridge-store.js";
import {
  BridgeHub,
  BUNDLE_PATH,
} from "../../server/features/device-bridges/bridge-hub.js";
import { tokenHash } from "../../server/features/device-bridges/bridge-pairing.js";
import { bridgeNodePin } from "../../server/features/device-bridges/bridge-node.js";
import { attachBridgeWebSocket } from "../../server/http/bridge-websocket.js";
import { manualTimers } from "../helpers/manual-timers.js";
import { until } from "../helpers/live-hub-subscriber.js";

// When the hub asks a bridge to update (bridge-hub.js), and what the view says about
// it, over a real WebSocket with a scripted client. The target hash and whether the
// bridge is idle are injected; time moves only with `clock.advance`.
const A = "a".repeat(64);
const B = "b".repeat(64);
const C = "c".repeat(64);
const secret = `token-${"1".padStart(37, "0")}`;

async function fixture(t, { idle = () => -Infinity, hub: hubOptions = {} } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-updates-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new BridgeStore({ dataDir });
  const bridge = store.create({ name: "One", tokenHash: tokenHash(secret), origin: "" });
  const clock = manualTimers();
  const state = { target: B, idle, origins: [], node: null };
  let changes = 0;
  const hub = new BridgeHub({
    store,
    timers: clock.timers,
    now: clock.now,
    changed: () => changes++,
    target: (origin) => {
      state.origins.push(origin);
      return state.target;
    },
    idle: (id) => state.idle(id, clock.now()),
    node: () => state.node,
    log: () => {},
    ...hubOptions,
  });
  const config = { port: 0, network: { enabled: false }, networkHosts: new Set() };
  const server = http.createServer((_req, res) => res.writeHead(404).end());
  const wss = attachBridgeWebSocket(server, {
    bridges: () => ({ store, hub }),
    effective: () => config,
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  config.port = server.address().port;
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.ws.terminate();
    hub.close();
    await new Promise((resolve) => wss.close(resolve));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  // A client that says hello with `fields` and answers update requests with `answer`.
  const greeted = async (fields = {}, answer = () => ({ t: "answer" })) => {
    const ws = new WebSocket(`ws://127.0.0.1:${config.port}/bridge/connect`, {
      headers: { authorization: `Bearer ${secret}` },
    });
    const messages = [];
    const client = {
      ws,
      messages,
      updates: () => messages.filter((m) => m.t === "update"),
    };
    clients.push(client);
    ws.on("message", (data) => {
      const message = JSON.parse(data.toString());
      messages.push(message);
      const reply = message.t === "update" ? answer(message) : null;
      if (reply) ws.send(JSON.stringify({ ...reply, id: message.id }));
    });
    client.closed = new Promise((resolve) => ws.on("close", resolve));
    await new Promise((resolve) => ws.on("open", resolve));
    ws.send(
      JSON.stringify({
        t: "hello",
        protocol: 1,
        hash: A,
        url: `http://127.0.0.1:${config.port}`,
        autoUpdate: true,
        update: { state: "ok" },
        ...fields,
      }),
    );
    await until(() => messages.some((m) => m.t === "welcome"), 3000);
    return client;
  };
  const update = () => hub.view().find((entry) => entry.id === bridge.id).update;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  return {
    hub,
    bridge,
    clock,
    state,
    greeted,
    update,
    settle,
    changes: () => changes,
    origin: () => `http://127.0.0.1:${config.port}`,
  };
}

test("an idle bridge on another hash is asked to update after its welcome, against its own origin", async (t) => {
  const f = await fixture(t);
  const client = await f.greeted();
  await until(() => client.updates().length === 1, 3000);
  assert.equal(client.messages[0].t, "welcome");
  assert.deepEqual((({ t, hash, url }) => ({ t, hash, url }))(client.updates()[0]), {
    t: "update",
    hash: B,
    url: BUNDLE_PATH,
  });
  assert.equal(BUNDLE_PATH, "/bridge/agentpier-device-bridge.mjs");
  assert.ok(f.state.origins.every((origin) => origin === f.origin()));
  await f.settle();
  assert.deepEqual(f.update(), {
    state: "updating",
    hash: A,
    target: B,
    failedHash: null,
    problem: null,
    probation: false,
    node: null,
    nodeTarget: null,
    failedNode: null,
    nodeRefused: null,
  });
  // Asked once per target and link, whatever changes follow.
  f.hub.offerUpdates();
  await f.settle();
  assert.equal(client.updates().length, 1);
  // The bridge restarts on the new version: its next hello says so.
  client.ws.close();
  await client.closed;
  assert.equal(f.update().state, "updating");
  const next = await f.greeted({ hash: B, update: { state: "probation" } });
  await f.settle();
  assert.equal(next.updates().length, 0);
  assert.equal(f.update().state, "current");
  assert.equal(f.update().probation, true);
});

test("a busy bridge is announced the update as soon as its last device becomes idle, without a reconnect", async (t) => {
  let busy = true;
  const f = await fixture(t, { idle: () => (busy ? null : -Infinity) });
  const client = await f.greeted();
  await f.settle();
  assert.equal(client.updates().length, 0);
  assert.equal(f.update().state, "outdated");
  busy = false;
  const before = f.changes();
  f.hub.offerUpdates();
  await until(() => client.updates().length === 1, 3000);
  assert.ok(f.changes() > before, "the view changes when the update is asked");
  assert.equal(f.update().state, "updating");
});

test("a bridge busy only through recent use is asked when that use is old enough", async (t) => {
  const f = await fixture(t, { idle: () => 90_000 });
  const client = await f.greeted();
  await f.settle();
  assert.equal(client.updates().length, 0);
  // In steps, so the client's pongs arrive between the hub's pings.
  for (let i = 0; i < 9; i++) {
    await f.clock.advance(9_900);
    await f.settle();
  }
  assert.equal(client.updates().length, 0);
  await f.clock.advance(1000);
  await until(() => client.updates().length === 1, 3000);
});

test("a bridge busy for another reason is looked at again after a minute", async (t) => {
  let busy = true;
  const f = await fixture(t, { idle: () => (busy ? null : -Infinity) });
  const client = await f.greeted();
  await f.settle();
  busy = false;
  await f.clock.advance(60_000);
  await until(() => client.updates().length === 1, 3000);
});

test("a bridge with autoUpdate false is shown manual and never announced", async (t) => {
  const f = await fixture(t);
  const client = await f.greeted({ autoUpdate: false });
  f.hub.offerUpdates();
  await f.settle();
  assert.equal(client.updates().length, 0);
  assert.equal(f.update().state, "manual");
});

test("a hash that failed is shown failed and not announced again", async (t) => {
  const f = await fixture(t);
  const client = await f.greeted({ update: { state: "failed", failedHash: B } });
  f.hub.offerUpdates();
  await f.settle();
  assert.equal(client.updates().length, 0);
  assert.equal(f.update().state, "failed");
  assert.equal(f.update().failedHash, B);
  // A newer AgentPier is offered again.
  f.state.target = C;
  f.hub.offerUpdates();
  await until(() => client.updates().length === 1, 3000);
  assert.equal(client.updates()[0].hash, C);
});

test("a refused update is shown with its code and not asked again on that link", async (t) => {
  const f = await fixture(t);
  const client = await f.greeted({}, () => ({
    t: "failed",
    code: "DEVICE_BRIDGE_UPDATE_HASH_MISMATCH",
  }));
  await until(() => f.update().problem !== null, 3000);
  assert.equal(f.update().state, "outdated");
  assert.equal(f.update().problem, "DEVICE_BRIDGE_UPDATE_HASH_MISMATCH");
  f.hub.offerUpdates();
  await f.settle();
  assert.equal(client.updates().length, 1);
  // Auto-update turned off since the hello, or the hash failed meanwhile.
  for (const [code, state] of [
    ["DEVICE_BRIDGE_UPDATE_OFF", "manual"],
    ["DEVICE_BRIDGE_UPDATE_FAILED_BEFORE", "failed"],
  ]) {
    client.ws.close();
    await client.closed;
    const other = await f.greeted({}, () => ({ t: "failed", code }));
    await until(() => f.update().problem === code, 3000);
    assert.equal(f.update().state, state);
    other.ws.close();
    await other.closed;
  }
});

test("a client of an older protocol major is asked to update too", async (t) => {
  const f = await fixture(t);
  const client = await f.greeted({ protocol: 0 });
  await until(() => client.updates().length === 1, 3000);
});

test("without a hash (a development build) or a build there is nothing to compare", async (t) => {
  const f = await fixture(t);
  const client = await f.greeted({ hash: undefined });
  await f.settle();
  assert.equal(client.updates().length, 0);
  assert.equal(f.update().state, null);
  f.state.target = null;
  assert.equal(f.update().state, null);
});

test("the owner's request sends the update to a busy bridge with auto-update off, marked manual", async (t) => {
  const f = await fixture(t, { idle: () => null });
  const client = await f.greeted({ autoUpdate: false });
  await f.settle();
  assert.equal(f.update().state, "manual");
  const view = f.hub.requestUpdate(f.bridge.id);
  assert.equal(view.update.state, "updating");
  await until(() => client.updates().length === 1, 3000);
  const [sent] = client.updates();
  assert.deepEqual(
    (({ hash, url, manual, force }) => ({ hash, url, manual, force }))(sent),
    { hash: B, url: BUNDLE_PATH, manual: true, force: undefined },
  );
  await f.settle();
  assert.equal(f.update().state, "updating");
});

test("the owner's request is refused offline, up to date, for a failed hash and without a build", async (t) => {
  const f = await fixture(t);
  const refused = (code, options) =>
    assert.throws(() => f.hub.requestUpdate(f.bridge.id, options), { code, status: 409 });
  assert.throws(() => f.hub.requestUpdate("b-0000000000ff"), {
    code: "DEVICE_BRIDGE_NOT_FOUND",
  });
  refused("DEVICE_BRIDGE_OFFLINE");
  let client = await f.greeted({ hash: B });
  refused("DEVICE_BRIDGE_UP_TO_DATE");
  client.ws.close();
  await client.closed;
  client = await f.greeted({ update: { state: "failed", failedHash: B } });
  refused("DEVICE_BRIDGE_UPDATE_FAILED");
  f.state.target = null;
  refused("DEVICE_BRIDGE_NOT_BUILT");
  f.state.target = B;
  // With force the failed hash is tried again.
  assert.equal(
    f.hub.requestUpdate(f.bridge.id, { force: true }).update.state,
    "updating",
  );
  await until(() => client.updates().length === 1, 3000);
  assert.equal(client.updates()[0].force, true);
  client.ws.close();
  await client.closed;
  await f.greeted({ hash: undefined });
  refused("DEVICE_BRIDGE_UPDATE_UNSUPPORTED");
});

test("an update refused while a phone is in use or on probation is offered again later", async (t) => {
  for (const code of ["DEVICE_BRIDGE_UPDATE_IN_USE", "DEVICE_BRIDGE_UPDATE_PROBATION"]) {
    const f = await fixture(t);
    let refusals = 1;
    const client = await f.greeted({}, () =>
      refusals-- > 0 ? { t: "failed", code } : { t: "answer" },
    );
    await until(() => f.update().problem === code, 3000);
    assert.equal(f.update().state, "outdated");
    // In steps, so the client's pongs arrive between the hub's pings.
    for (let i = 0; i < 6; i++) {
      await f.clock.advance(10_000);
      await f.settle();
    }
    await until(() => client.updates().length === 2, 3000);
    await f.settle();
    assert.equal(f.hub.online(f.bridge.id), true);
    assert.equal(f.update().state, "updating");
  }
});

test("a bridge that went away before answering is not shown updating", async (t) => {
  const f = await fixture(t);
  const client = await f.greeted({}, () => null);
  await until(() => client.updates().length === 1, 3000);
  assert.equal(f.update().state, "updating");
  client.ws.close();
  await client.closed;
  await until(() => !f.hub.online(f.bridge.id), 3000);
  assert.equal(f.update().state, "outdated");
});

test("the owner's request while the same update is under way changes nothing", async (t) => {
  const f = await fixture(t, { idle: () => null });
  const client = await f.greeted({}, () => null);
  const first = f.hub.requestUpdate(f.bridge.id);
  await until(() => client.updates().length === 1, 3000);
  const again = f.hub.requestUpdate(f.bridge.id);
  assert.deepEqual(again.update, first.update);
  await f.settle();
  assert.equal(client.updates().length, 1);
});

// The bridge's own Node (bridge-node.js): pinned at 26.12.1 with made-up sums.
const pin = (version) =>
  bridgeNodePin({
    version,
    baseUrl: "https://nodejs.org/dist",
    checksums: {
      "darwin-arm64": "1".repeat(64),
      "darwin-x64": "2".repeat(64),
      "linux-arm64": "3".repeat(64),
      "linux-x64": "4".repeat(64),
    },
  });
const ownNode = { privateNode: true, os: "linux", arch: "arm64", node: "26.12.0" };

test("a bridge with its own Node on another version is asked for the pinned Node, with its system's archive", async (t) => {
  const f = await fixture(t);
  f.state.node = pin("26.12.1");
  f.state.target = A;
  const client = await f.greeted(ownNode);
  await until(() => client.updates().length === 1, 3000);
  const [asked] = client.updates();
  assert.equal(asked.hash, A);
  assert.deepEqual(asked.node, {
    version: "26.12.1",
    url: "https://nodejs.org/dist/v26.12.1/node-v26.12.1-linux-arm64.tar.gz",
    sha256: "3".repeat(64),
  });
  await f.settle();
  assert.equal(f.update().state, "updating");
  assert.equal(f.update().nodeTarget, "26.12.1");
  f.hub.offerUpdates();
  await f.settle();
  assert.equal(client.updates().length, 1, "asked once per target and Node");
  client.ws.close();
  await client.closed;
  // Back on the pinned Node, with the same bundle: current.
  const next = await f.greeted({ ...ownNode, node: "26.12.1" });
  await f.settle();
  assert.equal(next.updates().length, 0);
  assert.equal(f.update().state, "current");
});

test("a bridge without its own Node is never asked for Node, and a system without a pinned archive neither", async (t) => {
  const f = await fixture(t);
  f.state.node = pin("26.12.1");
  f.state.target = A;
  const plain = await f.greeted({ ...ownNode, privateNode: false });
  await f.settle();
  assert.equal(plain.updates().length, 0);
  assert.equal(f.update().state, "current");
  assert.equal(f.update().nodeTarget, null);
  plain.ws.close();
  await plain.closed;
  const other = await f.greeted({ ...ownNode, arch: "riscv64" });
  await f.settle();
  assert.equal(other.updates().length, 0);
  assert.equal(f.update().state, "current");
  // A bundle update to such a bridge carries no Node.
  other.ws.close();
  await other.closed;
  f.state.target = B;
  const bundleOnly = await f.greeted({ ...ownNode, privateNode: false });
  await until(() => bundleOnly.updates().length === 1, 3000);
  assert.equal(bundleOnly.updates()[0].node, undefined);
});

test("a Node version that failed is shown failed and not offered again, while a new bundle still is", async (t) => {
  const f = await fixture(t);
  f.state.node = pin("26.12.1");
  f.state.target = A;
  const failed = { ...ownNode, update: { state: "failed", failedNode: "26.12.1" } };
  const client = await f.greeted(failed);
  await f.settle();
  assert.equal(client.updates().length, 0);
  assert.equal(f.update().state, "failed");
  assert.equal(f.update().failedNode, "26.12.1");
  // The owner may force it.
  assert.throws(() => f.hub.requestUpdate(f.bridge.id), {
    code: "DEVICE_BRIDGE_UPDATE_FAILED",
  });
  f.hub.requestUpdate(f.bridge.id, { force: true });
  await until(() => client.updates().length === 1, 3000);
  assert.equal(client.updates()[0].force, true);
  assert.equal(client.updates()[0].node.version, "26.12.1");
  client.ws.close();
  await client.closed;
  // A new bundle is offered, with the Node the request names; the bridge skips a
  // Node that failed there (client/bridge-updater.js).
  f.state.target = B;
  const again = await f.greeted(failed);
  await until(() => again.updates().length === 1, 3000);
  assert.equal(again.updates()[0].hash, B);
  // A pin of another version is offered at once.
  again.ws.close();
  await again.closed;
  f.state.node = pin("26.13.0");
  f.state.target = A;
  const newer = await f.greeted(failed);
  await until(() => newer.updates().length === 1, 3000);
  assert.equal(newer.updates()[0].node.version, "26.13.0");
});

test("the owner's request with only the Node differing is sent, and up to date once both match", async (t) => {
  const f = await fixture(t, { idle: () => null });
  f.state.node = pin("26.12.1");
  f.state.target = A;
  const client = await f.greeted({ ...ownNode, autoUpdate: false });
  await f.settle();
  assert.equal(f.update().state, "manual");
  f.hub.requestUpdate(f.bridge.id);
  await until(() => client.updates().length === 1, 3000);
  assert.equal(client.updates()[0].manual, true);
  assert.equal(client.updates()[0].node.version, "26.12.1");
  client.ws.close();
  await client.closed;
  await f.greeted({ ...ownNode, node: "26.12.1" });
  assert.throws(() => f.hub.requestUpdate(f.bridge.id), {
    code: "DEVICE_BRIDGE_UP_TO_DATE",
  });
});

test("a Node the bridge could not prepare is not offered again until the pin changes", async (t) => {
  const f = await fixture(t);
  f.state.node = pin("26.12.1");
  f.state.target = A;
  const refused = {
    ...ownNode,
    update: {
      state: "ok",
      nodeRefused: { version: "26.12.1", code: "DEVICE_BRIDGE_UPDATE_NODE_BROKEN" },
    },
  };
  const client = await f.greeted(refused);
  await f.settle();
  assert.equal(client.updates().length, 0);
  assert.equal(f.update().state, "failed");
  assert.deepEqual(f.update().nodeRefused, {
    version: "26.12.1",
    code: "DEVICE_BRIDGE_UPDATE_NODE_BROKEN",
  });
  // A new bundle still is offered; the bridge leaves the refused Node out.
  client.ws.close();
  await client.closed;
  f.state.target = B;
  const bundle = await f.greeted(refused);
  await until(() => bundle.updates().length === 1, 3000);
  bundle.ws.close();
  await bundle.closed;
  // Another pinned version is offered.
  f.state.target = A;
  f.state.node = pin("26.13.0");
  const newer = await f.greeted(refused);
  await until(() => newer.updates().length === 1, 3000);
  assert.equal(newer.updates()[0].node.version, "26.13.0");
});

test("an offer with Node waits longer for its answer than the bridge's Node download", async (t) => {
  const f = await fixture(t, { hub: { updateTimeoutMs: 100 } });
  f.state.node = pin("26.12.1");
  // A bundle-only offer that is never answered times out.
  const silent = () => null;
  const plain = await f.greeted({ privateNode: false }, silent);
  await until(() => f.update().problem !== null, 3000);
  assert.equal(f.update().problem, "DEVICE_BRIDGE_TIMEOUT");
  plain.ws.close();
  await plain.closed;
  // One that carries Node does not, within the same time.
  const withNode = await f.greeted(ownNode, silent);
  await until(() => withNode.updates().length === 1, 3000);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(f.update().problem, null);
  assert.equal(f.update().state, "updating");
});
