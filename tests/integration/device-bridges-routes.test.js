import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { WebSocket } from "ws";
import { applicationFixture } from "../helpers/application.js";
import { subscribe, until } from "../helpers/live-hub-subscriber.js";
import { openLive } from "../helpers/live-socket.js";
import { signedInUser } from "../helpers/users.js";
import { liveGate } from "../../server/application/live-wiring.js";
import { deviceBridgesTopic } from "../../server/features/device-bridges/live-topics.js";
import { userMayWatch } from "../../server/http/route-access.js";
import { routeInventory } from "../../server/http/route-inventory.js";

// The owner's bridge routes, the machine paths and the topic `devices.bridges` on a
// whole application.
const post = (f, endpoint, body) => f.request(endpoint, { method: "POST", body });
const audited = (f, action) => f.application.audit.list({ action }).events;
const bridgesOf = (frame) => frame.data.bridges;

// What a bridge computer sends: the claim (no browser, no login) and the link.
async function claim(f, code, name = "Studio Mac") {
  const response = await fetch(`${f.url}/bridge/claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name }),
  });
  return { status: response.status, body: await response.json() };
}
function link(f, token) {
  const ws = new WebSocket(`${f.url.replace("http", "ws")}/bridge/connect`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const messages = [];
  ws.on("message", (data, binary) => binary || messages.push(JSON.parse(String(data))));
  ws.on("error", () => {});
  return {
    ws,
    messages,
    closed: new Promise((resolve) => ws.on("close", resolve)),
    async hello(extra = {}) {
      await new Promise((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("unexpected-response", (_req, res) =>
          reject(new Error(`${res.statusCode}`)),
        );
      });
      ws.send(
        JSON.stringify({
          t: "hello",
          protocol: 1,
          os: "darwin",
          arch: "arm64",
          ...extra,
        }),
      );
      await until(() => messages.some((m) => m.t === "welcome"), 3000);
    },
  };
}
// Every string anywhere in `value`, with its key.
function* walk(value, key = "") {
  if (Array.isArray(value)) for (const item of value) yield* walk(item, key);
  else if (value && typeof value === "object")
    for (const [name, item] of Object.entries(value)) yield* walk(item, name);
  else yield [key, value];
}

test("the owner makes a code, a claim shows on the topic, and the link shows online", async (t) => {
  const f = await applicationFixture(t);
  const live = subscribe(f.application.live, "devices.bridges");
  t.after(() => live.stop());
  const first = await live.next((frame) => frame.type === "snapshot");
  assert.deepEqual(first.data, { bridges: [], codes: [], kit: { state: "absent" } });

  const made = await post(f, "/api/devices/bridges/pairing");
  assert.equal(made.status, 201);
  const pairing = await made.json();
  const origin = new URL(f.url);
  assert.equal(pairing.url, `http://127.0.0.1:${origin.port}`);
  assert.match(pairing.code, /^[A-HJ-NP-Z2-9]{8}$/);
  // How long the code is valid, by the server's clock: the dialog counts down from it.
  assert.ok(
    pairing.expiresInMs > 590_000 && pairing.expiresInMs <= 600_000,
    String(pairing.expiresInMs),
  );
  assert.equal(
    pairing.command,
    `curl -fsSL ${pairing.url}/bridge/install.sh | sh -s -- --pair ${pairing.code}`,
  );
  // Neither Tailscale nor network mode: loopback is all there is.
  assert.deepEqual(pairing.addresses, [
    { url: pairing.url, via: "local", command: pairing.command },
  ]);
  await live.next((frame) => frame.data?.codes?.[0]?.id === pairing.id);

  const claimed = await claim(f, pairing.code);
  assert.equal(claimed.status, 200);
  const { token, bridgeId } = claimed.body;
  const seen = await live.next((frame) => frame.data?.codes?.[0]?.claimedBy === bridgeId);
  assert.deepEqual(
    bridgesOf(seen).map((bridge) => [bridge.id, bridge.name, bridge.online]),
    [[bridgeId, "Studio Mac", false]],
  );
  const [row] = audited(f, "device-bridge.paired");
  assert.deepEqual(
    [row?.resourceType, row?.resourceId, row?.source, row?.details],
    ["device-bridge", bridgeId, "system", {}],
  );

  const bridge = link(f, token);
  t.after(() => bridge.ws.terminate());
  await bridge.hello();
  const online = await live.next((frame) => bridgesOf(frame)?.[0]?.online === true);
  assert.equal(bridgesOf(online)[0].os, "darwin");
  const listed = await (await f.request("/api/devices/bridges")).json();
  assert.deepEqual(listed, f.application.deviceBridges.view());
  assert.equal(listed.bridges[0].online, true);

  // A rename shows too; a bad name is refused as the device routes refuse.
  const renamed = await f.request(`/api/devices/bridges/${bridgeId}`, {
    method: "PATCH",
    body: { name: "Desk" },
  });
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.json()).name, "Desk");
  await live.next((frame) => bridgesOf(frame)?.[0]?.name === "Desk");
  const refused = await f.request(`/api/devices/bridges/${bridgeId}`, {
    method: "PATCH",
    body: { name: "" },
  });
  assert.deepEqual(
    [refused.status, await refused.json()],
    [400, { code: "DEVICE_BRIDGE_NAME_INVALID", error: "DEVICE_BRIDGE_NAME_INVALID" }],
  );
  // The link drops: the topic follows.
  bridge.ws.terminate();
  await live.next((frame) => bridgesOf(frame)?.[0]?.online === false);
});

test("unpair closes the link with 4003 and forgets its phones", async (t) => {
  const f = await applicationFixture(t);
  const { code } = f.application.deviceBridges.pairing.createCode();
  const { token, bridgeId } = (await claim(f, code)).body;
  const bridge = link(f, token);
  t.after(() => bridge.ws.terminate());
  await bridge.hello();
  const devices = f.application.devices;
  const phone = devices.store.addPhone({
    name: "Pixel 8",
    bridgeId,
    identity: "37211FDJH00ABC",
    model: "Pixel 8",
  });
  const other = devices.store.addPhone({
    name: "Other",
    bridgeId: "b-000000000001",
    identity: "X1",
  });
  const removed = await f.request(`/api/devices/bridges/${bridgeId}`, {
    method: "DELETE",
  });
  assert.equal(removed.status, 204);
  assert.equal(await bridge.closed, 4003);
  assert.deepEqual(
    devices.store.list().map((record) => record.id),
    [other.id],
  );
  assert.equal(
    audited(f, "device.forgotten").some((row) => row.resourceId === phone.id),
    true,
  );
  const [row] = audited(f, "device-bridge.unpaired");
  assert.deepEqual([row?.resourceId, row?.source, row?.details], [bridgeId, "user", {}]);
  assert.deepEqual(f.application.deviceBridges.view().bridges, []);
  // The token is dead and the bridge is gone.
  const again = link(f, token);
  await assert.rejects(again.hello(), /401/);
  for (const [method, body] of [
    ["DELETE", undefined],
    ["PATCH", { name: "x" }],
  ]) {
    const response = await f.request(`/api/devices/bridges/${bridgeId}`, {
      method,
      body,
    });
    assert.deepEqual(
      [response.status, (await response.json()).code],
      [404, "DEVICE_BRIDGE_NOT_FOUND"],
    );
  }
});

test("a bridge that unpairs itself is audited as the system", async (t) => {
  const f = await applicationFixture(t);
  const { code } = f.application.deviceBridges.pairing.createCode();
  const { token, bridgeId } = (await claim(f, code)).body;
  const response = await fetch(`${f.url}/bridge/unpair`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 204);
  const [row] = audited(f, "device-bridge.unpaired");
  assert.deepEqual([row?.resourceId, row?.source], [bridgeId, "system"]);
  assert.deepEqual(f.application.deviceBridges.store.list(), []);
});

test("a re-paired computer keeps its id and its old link closes with 4001", async (t) => {
  const f = await applicationFixture(t);
  const bridges = f.application.deviceBridges;
  const first = (await claim(f, bridges.pairing.createCode().code)).body;
  const old = link(f, first.token);
  t.after(() => old.ws.terminate());
  await old.hello();
  const response = await fetch(`${f.url}/bridge/claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: bridges.pairing.createCode().code,
      name: "Studio Mac",
      replaces: first.token,
    }),
  });
  const second = await response.json();
  assert.equal(second.bridgeId, first.bridgeId);
  assert.equal(await old.closed, 4001);
  assert.equal(audited(f, "device-bridge.replaced")[0]?.resourceId, first.bridgeId);
});

test("the topic never carries a token, a token hash or a code", async (t) => {
  const f = await applicationFixture(t);
  const live = subscribe(f.application.live, "devices.bridges");
  t.after(() => live.stop());
  const made = await (await post(f, "/api/devices/bridges/pairing")).json();
  const open = await (await post(f, "/api/devices/bridges/pairing")).json();
  const { token } = (await claim(f, made.code)).body;
  const bridge = link(f, token);
  t.after(() => bridge.ws.terminate());
  await bridge.hello();
  await live.next((frame) => bridgesOf(frame)?.[0]?.online === true);
  const values = [
    ...live.frames.map((frame) => frame.data),
    await (await f.request("/api/devices/bridges")).json(),
  ];
  for (const value of values)
    for (const [key, item] of walk(value)) {
      assert.equal(/token/i.test(key), false, key);
      if (typeof item !== "string") continue;
      assert.doesNotMatch(item, /^[A-HJ-NP-Z2-9]{8}$/, key);
      assert.notEqual(item, token);
      assert.notEqual(item, made.code);
      assert.notEqual(item, open.code);
      // Bundle versions are public (X-AgentPier-Bridge-Hash); nothing else is a hash.
      if (!["hash", "target", "failedHash"].includes(key))
        assert.doesNotMatch(item, /^[0-9a-f]{64}$/, key);
    }
});

test("a restricted user gets 404 on every bridges route and cannot follow the topic", async (t) => {
  const f = await applicationFixture(t);
  const { cookie } = await signedInUser(f);
  for (const [method, endpoint] of [
    ["GET", "/api/devices/bridges"],
    ["POST", "/api/devices/bridges/pairing"],
    ["PATCH", "/api/devices/bridges/b-000000000001"],
    ["DELETE", "/api/devices/bridges/b-000000000001"],
    ["POST", "/api/devices/bridges/b-000000000001/update"],
    ["POST", "/api/devices/bridges/b-000000000001/simulators"],
    ["POST", "/api/devices/bridges/b-000000000001/iphones"],
    ["POST", "/api/devices/bridges/b-000000000001/ios/prepare"],
    ["PUT", "/api/devices/bridges/b-000000000001/simulator-apps"],
    ["PUT", "/api/devices/bridges/b-000000000001/ios-team"],
  ]) {
    const response = await f.request(endpoint, {
      method,
      headers: { cookie },
      ...(method === "PATCH" ? { body: { name: "x" } } : {}),
      ...(method === "PUT" ? { body: { allowed: false, team: "ABCDE12345" } } : {}),
    });
    assert.equal(response.status, 404, `${method} ${endpoint}`);
    assert.equal(JSON.stringify(await response.json()).includes("DEVICE"), false);
  }
  assert.deepEqual(f.application.deviceBridges.pairing.openCodes(), []);
  const topic = deviceBridgesTopic(f.application);
  assert.equal(topic.authorize({ role: "owner" }), true);
  assert.equal(topic.authorize({ role: "user" }), false);
  assert.equal(topic.authorize(null), false);
  assert.equal(liveGate({ role: "user" }, topic.name), false);
  assert.equal(userMayWatch(topic.name), false);
  const live = openLive(f, cookie);
  await live.next((frame) => frame.type === "hello");
  live.send({ op: "sub", topic: "devices.bridges" });
  assert.deepEqual(await live.next((frame) => frame.topic === "devices.bridges"), {
    type: "error",
    topic: "devices.bridges",
    code: "unknown-topic",
  });
});

test("the route inventory lists the bridges routes", async (t) => {
  const f = await applicationFixture(t);
  const keys = routeInventory(f.application).map(
    ({ method, path }) => `${method} ${path}`,
  );
  for (const expected of [
    "GET /api/devices/bridges",
    "POST /api/devices/bridges/pairing",
    "PATCH /api/devices/bridges/:id",
    "DELETE /api/devices/bridges/:id",
    "POST /api/devices/bridges/:id/update",
    "POST /api/devices/bridges/:id/phones",
    "POST /api/devices/bridges/:id/simulators",
    "POST /api/devices/bridges/:id/iphones",
    "POST /api/devices/bridges/:id/ios/prepare",
    "PUT /api/devices/bridges/:id/simulator-apps",
  ])
    assert.ok(keys.includes(expected), expected);
});

test("in plain-http network mode the pairing offers the network host and a link over it works", async (t) => {
  const f = await applicationFixture(t, {
    network: { enabled: true, bind: "0.0.0.0", hosts: ["bridge-lab.lan"] },
  });
  const { port } = new URL(f.url);
  const host = `bridge-lab.lan:${port}`;
  const pairing = await (await post(f, "/api/devices/bridges/pairing")).json();
  // The owner's browser is on loopback, which another computer cannot reach.
  assert.equal(pairing.addresses.at(-1).via, "local");
  assert.equal(pairing.addresses.at(-1).url, `http://127.0.0.1:${port}`);
  assert.ok(
    pairing.addresses.some(
      (entry) => entry.via === "network" && entry.url === `http://${host}`,
    ),
  );
  assert.equal(pairing.addresses[0].via, "network");
  assert.equal(pairing.url, pairing.addresses[0].url);
  assert.match(pairing.command, / --pair [A-HJ-NP-Z2-9]{8} --accept-plain-http$/);
  // The bridge claims and connects over the network host with plain http and ws.
  const claimed = await new Promise((resolve, reject) => {
    const body = JSON.stringify({ code: pairing.code, name: "Lab" });
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: "/bridge/claim",
        method: "POST",
        headers: {
          host,
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
        },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
  assert.equal(claimed.status, 200);
  const { token, bridgeId } = claimed.body;
  const bridges = f.application.deviceBridges;
  assert.equal(bridges.store.get(bridgeId).origin, `http://${host}`);
  const ws = new WebSocket(`ws://127.0.0.1:${port}/bridge/connect`, {
    headers: { authorization: `Bearer ${token}`, host },
  });
  t.after(() => ws.terminate());
  ws.on("error", () => {});
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("unexpected-response", (_req, res) => reject(new Error(`${res.statusCode}`)));
  });
  ws.send(JSON.stringify({ t: "hello", protocol: 1 }));
  await until(() => bridges.hub.online(bridgeId), 3000);
  assert.equal(bridges.hub.connection(bridgeId).origin, `http://${host}`);
});

test("the owner asks an online bridge to update: 202 and the topic shows it updating", async (t) => {
  const f = await applicationFixture(t);
  const hub = f.application.deviceBridges.hub;
  hub.target = () => "b".repeat(64);
  const made = await (await post(f, "/api/devices/bridges/pairing")).json();
  const { token, bridgeId } = (await claim(f, made.code)).body;
  const update = (body) =>
    f.request(`/api/devices/bridges/${bridgeId}/update`, { method: "POST", body });
  const offline = await update();
  assert.equal(offline.status, 409);
  assert.deepEqual(await offline.json(), {
    code: "DEVICE_BRIDGE_OFFLINE",
    error: "DEVICE_BRIDGE_OFFLINE",
  });
  const unknown = await f.request("/api/devices/bridges/b-0000000000ff/update", {
    method: "POST",
  });
  assert.equal(unknown.status, 404);

  const bridge = link(f, token);
  t.after(() => bridge.ws.terminate());
  await bridge.hello({ hash: "a".repeat(64), autoUpdate: false });
  const live = subscribe(f.application.live, "devices.bridges");
  t.after(() => live.stop());
  const sent = await update({ force: true });
  assert.equal(sent.status, 202);
  assert.equal((await sent.json()).update.state, "updating");
  await until(() => bridge.messages.some((m) => m.t === "update"), 3000);
  const message = bridge.messages.find((m) => m.t === "update");
  assert.equal(message.manual, true);
  assert.equal(message.force, true);
  await live.next((frame) => bridgesOf(frame)?.[0]?.update?.state === "updating");
  const [row] = audited(f, "device-bridge.update-requested");
  assert.equal(row.resourceId, bridgeId);
  assert.equal(row.source, "user");
});

test("the owner's update is refused for a bridge that runs the current version", async (t) => {
  const f = await applicationFixture(t);
  f.application.deviceBridges.hub.target = () => "a".repeat(64);
  const made = await (await post(f, "/api/devices/bridges/pairing")).json();
  const { token, bridgeId } = (await claim(f, made.code)).body;
  const bridge = link(f, token);
  t.after(() => bridge.ws.terminate());
  await bridge.hello({ hash: "a".repeat(64) });
  const response = await f.request(`/api/devices/bridges/${bridgeId}/update`, {
    method: "POST",
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "DEVICE_BRIDGE_UP_TO_DATE");
});
