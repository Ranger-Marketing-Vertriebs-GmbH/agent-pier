import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BridgeHub } from "../../server/features/device-bridges/bridge-hub.js";
import { iphoneList } from "../../server/features/device-bridges/bridge-iphones.js";
import { manualTimers } from "../helpers/manual-timers.js";

// The iPhones a bridge on a Mac reports, as AgentPier keeps them
// (bridge-iphones.js) and shows them on the devices.bridges view (bridge-hub.js,
// bridge-found.js).
const UDID = "00008110-0000000000000001";
const iphone = (fields = {}) => ({
  udid: UDID,
  name: "Test iPhone",
  model: "iPhone 17 Pro Max",
  os: "27.2.1",
  transport: "usb",
  state: "ready",
  ...fields,
});
const device = {
  xcode: { version: "26.6", build: "17F113" },
  devicectl: "518.33",
  teams: [{ id: "ABCDE12345", name: "Test Developer" }],
  team: { id: "ABCDE12345", name: "Test Developer" },
  wda: { version: "16.15.3", state: "absent", problem: null },
  problem: null,
};

test("an iPhone list entry with a simulator UDID is dropped", () => {
  const kept = iphoneList([
    iphone(),
    iphone(),
    // A simulator's UUID never names an iPhone.
    iphone({ udid: "273E72B3-F994-4214-8E57-55DDDF660859" }),
    iphone({ udid: "../etc/passwd" }),
    iphone({ udid: "00008110-0000000000000002", state: "exploded" }),
    iphone({
      udid: "a".repeat(40),
      name: "n".repeat(500),
      os: "27; rm -rf",
      transport: "carrier-pigeon",
      serialNumber: "never kept",
      ecid: 1234,
    }),
    null,
  ]);
  assert.deepEqual(kept[0], iphone());
  assert.equal(kept.length, 2);
  assert.deepEqual(kept[1], {
    udid: "a".repeat(40),
    name: "n".repeat(100),
    model: "iPhone 17 Pro Max",
    os: "",
    transport: null,
    state: "ready",
  });
  for (const state of [
    "unpaired",
    "developer-mode-off",
    "preparing",
    "os-too-old",
    "disconnected",
  ])
    assert.equal(iphoneList([iphone({ state })])[0].state, state);
  const many = Array.from({ length: 40 }, (_, n) =>
    iphone({ udid: `00008110-${String(n).padStart(16, "0")}` }),
  );
  assert.equal(iphoneList(many).length, 16);
  assert.deepEqual(iphoneList("nope"), []);
  // An iOS version of up to four parts, as the client reports it.
  assert.equal(iphoneList([iphone({ os: "27.2.1.1" })])[0].os, "27.2.1.1");
  assert.equal(iphoneList([iphone({ os: "27.2.1.1.1" })])[0].os, "");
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

function hubOf(bridge, options = {}) {
  const clock = manualTimers();
  const counts = { changes: 0 };
  const hub = new BridgeHub({
    store: { list: () => [bridge], seen: () => {} },
    timers: clock.timers,
    changed: () => counts.changes++,
    log: () => {},
    ...options,
  });
  return { hub, counts };
}

test("found iPhones reach devices.bridges and clear when the link ends", () => {
  const bridge = { id: "bridge-1", name: "Desk Mac", createdAt: 1, lastSeenAt: 1 };
  const { hub, counts } = hubOf(bridge, {
    iphoneIdOf: (bridgeId, udid) =>
      bridgeId === "bridge-1" && udid === UDID ? "device-9" : null,
  });
  const heard = [];
  hub.onIphones((bridgeId, list) => heard.push([bridgeId, list.length]));
  const ws = socket();
  hub.accept(ws, bridge, "http://127.0.0.1");
  // Before its hello a link's list is not heard.
  ws.receive({ t: "iphones", list: [iphone()] });
  assert.deepEqual(hub.iphones("bridge-1"), []);
  ws.receive({
    t: "hello",
    protocol: 1,
    os: "darwin",
    capabilities: { "ios-device": device },
  });
  assert.equal(hub.listed("bridge-1", "iphones"), false);
  ws.receive({
    t: "iphones",
    list: [iphone(), iphone({ udid: "00008110-0000000000000002", state: "unpaired" })],
  });
  assert.equal(hub.listed("bridge-1", "iphones"), true);
  // The simulators' own flag is apart from the iPhones'.
  assert.equal(hub.listed("bridge-1"), false);
  const [view] = hub.view();
  assert.deepEqual(view.iphones, [
    { ...iphone(), deviceId: "device-9" },
    {
      ...iphone({ udid: "00008110-0000000000000002", state: "unpaired" }),
      deviceId: null,
    },
  ]);
  assert.deepEqual(view.capabilities["ios-device"], device);
  assert.deepEqual(heard, [["bridge-1", 2]]);
  assert.ok(counts.changes >= 2);
  // The link ends: the list goes, and listeners hear it.
  ws.emit("close");
  assert.deepEqual(hub.iphones("bridge-1"), []);
  assert.deepEqual(hub.view()[0].iphones, []);
  assert.deepEqual(heard.at(-1), ["bridge-1", 0]);
  hub.close();
});

test("a bridge without the ios-device capability has no iPhones", () => {
  for (const hello of [
    { os: "linux", capabilities: { "ios-device": device } },
    { os: "darwin", capabilities: { "ios-simulator": { problem: null } } },
  ]) {
    const bridge = { id: "bridge-2", name: "Box", createdAt: 1, lastSeenAt: 1 };
    const { hub } = hubOf(bridge);
    const ws = socket();
    hub.accept(ws, bridge, "http://127.0.0.1");
    ws.receive({ t: "hello", protocol: 1, ...hello });
    ws.receive({ t: "iphones", list: [iphone()] });
    assert.deepEqual(hub.iphones("bridge-2"), []);
    assert.equal(hub.listed("bridge-2", "iphones"), false);
    hub.close();
  }
});

test("a replaced link's lists are not heard as cleared; the new link starts empty", () => {
  const bridge = { id: "bridge-3", name: "Desk Mac", createdAt: 1, lastSeenAt: 1 };
  const { hub } = hubOf(bridge);
  const heard = [];
  hub.onIphones((bridgeId, list) => heard.push(list.length));
  hub.onPhones((bridgeId, list) => heard.push(`phones ${list.length}`));
  const hello = {
    t: "hello",
    protocol: 1,
    os: "darwin",
    capabilities: { "ios-device": device },
  };
  const first = socket();
  hub.accept(first, bridge, "http://127.0.0.1");
  first.receive(hello);
  first.receive({ t: "iphones", list: [iphone()] });
  const second = socket();
  hub.accept(second, bridge, "http://127.0.0.1");
  second.receive(hello);
  assert.deepEqual(hub.iphones("bridge-3"), []);
  assert.deepEqual(heard, [1]);
  hub.close();
});
