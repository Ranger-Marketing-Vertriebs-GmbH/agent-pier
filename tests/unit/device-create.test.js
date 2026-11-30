import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { manualTimers } from "../helpers/manual-timers.js";
import { memoryDeviceSource } from "../helpers/memory-device-source.js";
import { DeviceService } from "../../server/features/devices/device-service.js";
import { deviceError } from "../../server/features/devices/device-source.js";
import { writeDeviceSettings } from "../../server/features/devices/device-settings.js";

// How a device comes to exist (device-create.js): created on a source that manages
// its devices, counted toward the host's limits (emulators) or admitted by the
// source itself (the simulators of a Mac), or added by the owner from what a
// bridge found.
const image = "android-36-google_apis-r7";
const mac = "b-000000000001";
const owner = { kind: "owner" };
const agent = { kind: "agent", id: "a1", name: "Tester" };
const placement = {
  bridgeId: mac,
  deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
  runtime: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
};

function fixture(t, { settings } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-create-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  if (settings) writeDeviceSettings(dataDir, settings);
  const clock = manualTimers();
  const sdk = {
    reason: null,
    available: () => sdk.reason,
    manifest: { image: { id: image } },
  };
  const emulators = memoryDeviceSource({ image, sdk });
  const phones = memoryDeviceSource({ counted: false, kind: "phone" });
  const simulators = memoryDeviceSource({ counted: false, kind: "simulator" });
  const iphones = memoryDeviceSource({ counted: false, kind: "phone" });
  iphones.managed = false;
  const audited = [];
  const service = new DeviceService({
    dataDir,
    sdk,
    sources: {
      emulator: emulators,
      bridge: phones,
      simulator: simulators,
      iphone: iphones,
    },
    now: clock.now,
    timers: clock.timers,
    audit: (entry) => audited.push(entry),
  });
  const simulator = (name, creator = agent) =>
    service.create({ name, creator, source: "simulator", options: placement });
  return { service, emulators, simulators, iphones, sdk, audited, simulator };
}

test("a create on a managed, uncounted source runs and patches the identity the source returns", async (t) => {
  const { service, simulators, audited, simulator } = fixture(t);
  const made = await simulator("iPhone");
  const record = service.store.get(made.id);
  assert.deepEqual(record.bridge, { id: mac, identity: "UDID-1" });
  assert.equal(record.owned, true);
  assert.equal(record.model, placement.deviceType);
  assert.equal(record.runtime, placement.runtime);
  assert.deepEqual(record.creator, { kind: "agent", id: "a1", name: "Tester" });
  assert.deepEqual(simulators.calls("create"), [made.id]);
  assert.deepEqual(
    [made.kind, made.platform, made.place.kind, made.place.id, made.state, made.image],
    ["simulator", "ios", "bridge", mac, "stopped", null],
  );
  assert.equal(made.owned, true);
  assert.deepEqual(audited.at(-1), {
    action: "device.created",
    device: { id: made.id, name: "iPhone" },
    caller: { kind: "agent", id: "a1" },
  });
  // The creator may use and manage its own simulator.
  assert.deepEqual(service.permission(agent, made.id), { use: true, manage: true });
  // The source was asked with the record it was to create, and what it already has.
  const [intent, id, context] = simulators.admitted.at(-1);
  assert.equal(intent, "create");
  assert.equal(id, null);
  assert.deepEqual(context.devices, []);
  await simulator("Second");
  assert.deepEqual(
    simulators.admitted.at(-1)[2].devices.map(({ record, state }) => [record.id, state]),
    [[made.id, "stopped"]],
  );
});

test("a create on a managed, uncounted source does not take a host slot", async (t) => {
  const { service, emulators, simulator } = fixture(t, {
    settings: { maxDevices: 1, maxRunning: 1 },
  });
  await service.create({ name: "Emulator", creator: owner });
  await simulator("iPhone");
  assert.equal(service.view().counts.total, 1);
  await assert.rejects(service.create({ name: "Another", creator: owner }), {
    code: "DEVICE_LIMIT_TOTAL",
  });
  assert.equal(emulators.calls("create").length, 1);
});

test("source.admit refuses a create, and nothing is created", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  simulators.refuse = (record, intent) => {
    if (intent === "create")
      throw deviceError("DEVICE_LIMIT_TOTAL", { place: record.bridge.id });
  };
  await assert.rejects(simulator("iPhone"), {
    code: "DEVICE_LIMIT_TOTAL",
    place: mac,
    status: 409,
  });
  assert.deepEqual(simulators.calls("create"), []);
  assert.deepEqual(service.store.list(), []);
});

test("a create that the source fails leaves no record", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  simulators.gates.create = async () => {
    throw deviceError("DEVICE_BRIDGE_IOS_UNAVAILABLE");
  };
  await assert.rejects(simulator("iPhone"), { code: "DEVICE_BRIDGE_IOS_UNAVAILABLE" });
  assert.deepEqual(service.store.list(), []);
});

test("a create while the source cannot run a device is refused with its reason", async (t) => {
  const { service, simulators, sdk, simulator } = fixture(t);
  simulators.unavailable = "DEVICE_BRIDGE_OFFLINE";
  await assert.rejects(simulator("iPhone"), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
  assert.deepEqual(simulators.calls("create"), []);
  // The emulators' own reason does not stop a simulator.
  simulators.unavailable = null;
  sdk.reason = "DEVICES_NOT_INSTALLED";
  await simulator("iPhone");
  assert.equal(service.store.list().length, 1);
});

test("nothing creates a device on a source that does not manage its devices", async (t) => {
  const { simulators, simulator } = fixture(t);
  simulators.managed = false;
  await assert.rejects(simulator("iPhone"), {
    code: "DEVICE_NOT_SUPPORTED",
    action: "create",
  });
  assert.deepEqual(simulators.calls("create"), []);
});

test("addFound simulator adds a found simulator for use only, once", async (t) => {
  const { service, simulators, audited } = fixture(t);
  const found = {
    udid: "UDID-OWNER",
    name: "iPhone 17 Pro",
    model: placement.deviceType,
    runtime: placement.runtime,
  };
  simulators.found = (bridgeId, udid) =>
    bridgeId === mac && udid === found.udid ? found : null;
  const announced = [];
  simulators.announce = (record) => announced.push(record.id);
  const added = await service.addFound("simulator", {
    bridgeId: mac,
    identity: found.udid,
  });
  const record = service.store.get(added.id);
  assert.deepEqual(
    [record.name, record.owned, record.bridge.identity, record.model, record.runtime],
    ["iPhone 17 Pro", false, "UDID-OWNER", found.model, found.runtime],
  );
  assert.equal(record.creator.kind, "owner");
  assert.equal(added.owned, false);
  assert.deepEqual(announced, [added.id]);
  assert.deepEqual(audited.at(-1), {
    action: "device.added",
    device: { id: added.id, name: "iPhone 17 Pro" },
    caller: { kind: "owner" },
  });
  // Nothing was created on the Mac.
  assert.deepEqual(simulators.calls("create"), []);
  await assert.rejects(
    service.addFound("simulator", { bridgeId: mac, identity: found.udid }),
    {
      code: "DEVICE_BRIDGE_SIMULATOR_ADDED",
    },
  );
  await assert.rejects(
    service.addFound("simulator", { bridgeId: mac, identity: "UDID-NONE" }),
    {
      code: "DEVICE_BRIDGE_SIMULATOR_NOT_FOUND",
      status: 404,
    },
  );
  // A name of the owner's choice, and the free name of the same model.
  const second = { ...found, udid: "UDID-2" };
  simulators.found = (_bridge, udid) => (udid === "UDID-2" ? second : null);
  const named = await service.addFound("simulator", {
    bridgeId: mac,
    identity: "UDID-2",
  });
  assert.equal(named.name, "iPhone 17 Pro 2");
});

test("addFound iphone keeps owned false and refuses a second add of the same udid with DEVICE_BRIDGE_IPHONE_ADDED", async (t) => {
  const { service, iphones, audited } = fixture(t);
  const udid = "00008110-0000000000000001";
  const found = {
    udid,
    name: "Test iPhone",
    model: "iPhone 17 Pro Max",
    os: "27.2.1",
    state: "ready",
  };
  iphones.found = (bridgeId, id) => (bridgeId === mac && id === udid ? found : null);
  let ready = null;
  iphones.ready = () => ready;
  // Not ready: the refusal names the found state, or the Mac's own reason.
  found.state = "developer-mode-off";
  await assert.rejects(service.addFound("iphone", { bridgeId: mac, identity: udid }), {
    code: "DEVICE_BRIDGE_IPHONE_NOT_READY",
    status: 409,
    state: "developer-mode-off",
  });
  found.state = "ready";
  ready = "DEVICE_IPHONE_NEEDS_SIGNING";
  await assert.rejects(service.addFound("iphone", { bridgeId: mac, identity: udid }), {
    code: "DEVICE_BRIDGE_IPHONE_NOT_READY",
    reason: "DEVICE_IPHONE_NEEDS_SIGNING",
  });
  ready = null;
  await assert.rejects(
    service.addFound("iphone", { bridgeId: mac, identity: "00008110-0000000000000009" }),
    { code: "DEVICE_BRIDGE_IPHONE_NOT_FOUND", status: 404 },
  );
  assert.deepEqual(service.store.list(), []);
  const added = await service.addFound("iphone", { bridgeId: mac, identity: udid });
  const record = service.store.get(added.id);
  assert.deepEqual(
    [record.source, record.kind, record.platform, record.owned, record.model, record.os],
    ["iphone", "phone", "ios", false, "iPhone 17 Pro Max", "27.2.1"],
  );
  assert.equal(added.name, "Test iPhone");
  assert.deepEqual(audited.at(-1), {
    action: "device.added",
    device: { id: added.id, name: "Test iPhone" },
    caller: { kind: "owner" },
  });
  await assert.rejects(service.addFound("iphone", { bridgeId: mac, identity: udid }), {
    code: "DEVICE_BRIDGE_IPHONE_ADDED",
  });
  // manageable is false for an iPhone record and platformOf is ios.
  assert.equal(service.manageable(added.id), false);
  assert.equal(service.platformOf(added.id), "ios");
  await assert.rejects(
    service.addFound("watch", { bridgeId: mac, identity: udid }),
    TypeError,
  );
});

test("a create whose identity cannot be stored deletes what the source created", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  await simulator("First");
  // The bridge answers a udid another record of that Mac holds already.
  simulators.created = (record) => ({
    bridge: { id: record.bridge.id, identity: "UDID-1" },
  });
  const removed = [];
  simulators.remove = async (record) => removed.push(record.bridge.identity);
  await assert.rejects(simulator("Second"), { code: "DEVICE_BRIDGE_SIMULATOR_ADDED" });
  assert.deepEqual(removed, ["UDID-1"]);
  assert.deepEqual(
    service.store.list().map(({ name }) => name),
    ["First"],
  );
});

test("a simulator record whose create never finished stays at start for its source to settle", async (t) => {
  const { service, simulators } = fixture(t);
  // What a crash between the record and the bridge's answer leaves: the Mac may
  // have made the simulator, so its list decides (SimulatorSource).
  const left = service.store.addSimulator({
    name: "Unfinished",
    creator: agent,
    bridgeId: mac,
    udid: null,
    owned: true,
  });
  await service.start();
  t.after(() => service.shutdown({ graceMs: 0 }));
  assert.deepEqual(
    service.store.list().map(({ id }) => id),
    [left.id],
  );
  // Adopted with the udid its Mac lists for it, audited as created.
  service.settleDraft(left.id, "UDID-LATE");
  assert.deepEqual(service.store.get(left.id).bridge, { id: mac, identity: "UDID-LATE" });
  // A record with its identity is never dropped this way.
  service.settleDraft(left.id, null);
  assert.equal(service.store.get(left.id).name, "Unfinished");
  const other = service.store.addSimulator({
    name: "Never made",
    creator: agent,
    bridgeId: mac,
    udid: null,
    owned: true,
  });
  const removed = [];
  service.onRemoved((id) => removed.push(id));
  service.settleDraft(other.id, null);
  assert.deepEqual(removed, [other.id]);
  assert.deepEqual(simulators.calls("remove"), []);
});

test("a simulator's create on its Mac does not hold up other creates and starts", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  let release;
  const held = new Promise((resolve) => (release = resolve));
  simulators.gates.create = (record) => (record.name === "Slow" ? held : undefined);
  const slow = simulator("Slow");
  // The draft is written, and counts toward the Mac's limit, before the Mac answers.
  await new Promise((resolve) => setImmediate(resolve));
  const draft = service.store.list().find((record) => record.name === "Slow");
  assert.equal(draft.bridge.identity, null);
  assert.equal(service.creating.has(draft.id), true);
  const quick = await simulator("Quick");
  assert.equal(service.store.get(quick.id).bridge.identity !== null, true);
  const [, , context] = simulators.admitted.at(-1);
  assert.deepEqual(
    context.devices.map((device) => device.record.name),
    ["Slow"],
  );
  const emulator = await service.create({ name: "Pixel", creator: owner });
  assert.equal(emulator.kind, "emulator");
  release();
  await slow;
  assert.equal(service.creating.size, 0);
});

test("a create whose outcome on the Mac is unknown keeps its draft for the source to resolve", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  simulators.keepsDraft = (_record, error) => error.code === "DEVICE_BRIDGE_TIMEOUT";
  simulators.gates.create = () => Promise.reject(deviceError("DEVICE_BRIDGE_TIMEOUT"));
  await assert.rejects(simulator("Lost"), { code: "DEVICE_BRIDGE_TIMEOUT" });
  const [draft] = service.store.list();
  assert.equal(draft.name, "Lost");
  assert.equal(draft.bridge.identity, null);
  assert.equal(service.creating.size, 0);
  // A refusal says the Mac made nothing: the draft goes.
  simulators.gates.create = () => Promise.reject(deviceError("DEVICE_SIMULATOR_FAILED"));
  await assert.rejects(simulator("Refused"), { code: "DEVICE_SIMULATOR_FAILED" });
  assert.deepEqual(
    service.store.list().map((record) => record.name),
    ["Lost"],
  );
});
