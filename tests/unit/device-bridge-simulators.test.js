import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BridgeHub } from "../../server/features/device-bridges/bridge-hub.js";
import { simulatorList } from "../../server/features/device-bridges/bridge-simulators.js";
import { manualTimers } from "../helpers/manual-timers.js";

// The simulators a bridge reports, as AgentPier keeps them (bridge-simulators.js)
// and shows them on the devices.bridges view (bridge-hub.js).
const UDID = "273E72B3-F994-4214-8E57-55DDDF660859";
const simulator = (fields = {}) => ({
  udid: UDID,
  name: "iPhone 17",
  state: "booted",
  available: true,
  runtime: { id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5", name: "iOS 26.5" },
  deviceType: {
    id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
    name: "iPhone 17",
  },
  created: false,
  ...fields,
});

test("a malformed simulator is dropped and the rest kept, within the bounds", () => {
  const kept = simulatorList([
    simulator(),
    simulator(),
    simulator({ udid: "../etc/passwd" }),
    simulator({ udid: "11111111-2222-3333-4444-555555555555", state: "exploded" }),
    simulator({
      udid: "11111111-2222-3333-4444-555555555556",
      runtime: { id: "com.apple.CoreSimulator.SimRuntime.watchOS-26-5", name: "w" },
    }),
    simulator({
      udid: "11111111-2222-3333-4444-555555555557",
      name: "x".repeat(500),
      available: "yes",
      created: 1,
      extra: "dropped",
    }),
    null,
  ]);
  assert.deepEqual(kept[0], simulator());
  assert.equal(kept.length, 2);
  assert.deepEqual(
    [kept[1].name.length, kept[1].available, kept[1].created, kept[1].extra],
    [100, false, false, undefined],
  );
  const many = Array.from({ length: 100 }, (_, n) =>
    simulator({ udid: `11111111-2222-3333-4444-${String(n).padStart(12, "0")}` }),
  );
  assert.equal(simulatorList(many).length, 64);
  assert.deepEqual(simulatorList("nope"), []);
});

// A socket for BridgeHub#accept that keeps what the hub sends.
function socket() {
  const ws = new EventEmitter();
  ws.sent = [];
  ws.bufferedAmount = 0;
  ws.send = (frame) => ws.sent.push(frame);
  ws.ping = () => {};
  ws.close = () => setImmediate(() => ws.emit("close"));
  ws.terminate = () => ws.emit("close");
  ws.receive = (message) => ws.emit("message", JSON.stringify(message), false);
  return ws;
}

test("found simulators reach devices.bridges with the device each is, and go with the link", async () => {
  const bridge = { id: "bridge-1", name: "Desk Mac", createdAt: 1, lastSeenAt: 1 };
  const clock = manualTimers();
  let changes = 0;
  const heard = [];
  const hub = new BridgeHub({
    store: { list: () => [bridge], seen: () => {} },
    timers: clock.timers,
    changed: () => changes++,
    simulatorIdOf: (bridgeId, udid) =>
      bridgeId === "bridge-1" && udid === UDID ? "device-7" : null,
    log: () => {},
  });
  hub.onSimulators((bridgeId, list) => heard.push([bridgeId, list.length]));
  const ws = socket();
  hub.accept(ws, bridge, "http://127.0.0.1");
  // Before its hello a link's list is not heard.
  ws.receive({ t: "simulators", list: [simulator()] });
  assert.deepEqual(hub.simulators("bridge-1"), []);
  ws.receive({
    t: "hello",
    protocol: 1,
    os: "darwin",
    capabilities: { "ios-simulator": { problem: null } },
  });
  ws.receive({
    t: "simulators",
    list: [simulator(), simulator({ udid: "11111111-2222-3333-4444-555555555555" })],
  });
  assert.equal(hub.simulators("bridge-1").length, 2);
  const [view] = hub.view();
  assert.deepEqual(
    view.simulators.map((entry) => [entry.udid, entry.state, entry.deviceId]),
    [
      [UDID, "booted", "device-7"],
      ["11111111-2222-3333-4444-555555555555", "booted", null],
    ],
  );
  assert.deepEqual(heard, [["bridge-1", 2]]);
  assert.ok(changes >= 2);
  // The link ends: the list goes, and listeners hear it.
  ws.emit("close");
  assert.deepEqual(hub.simulators("bridge-1"), []);
  assert.deepEqual(hub.view()[0].simulators, []);
  assert.deepEqual(heard.at(-1), ["bridge-1", 0]);
  hub.close();
});

test("a bridge without the ios-simulator capability has no simulators", () => {
  const bridge = { id: "bridge-2", name: "Linux box", createdAt: 1, lastSeenAt: 1 };
  const clock = manualTimers();
  const hub = new BridgeHub({
    store: { list: () => [bridge], seen: () => {} },
    timers: clock.timers,
    log: () => {},
  });
  const ws = socket();
  hub.accept(ws, bridge, "http://127.0.0.1");
  ws.receive({ t: "hello", protocol: 1, os: "linux" });
  ws.receive({ t: "simulators", list: [simulator()] });
  assert.deepEqual(hub.simulators("bridge-2"), []);
  hub.close();
});
