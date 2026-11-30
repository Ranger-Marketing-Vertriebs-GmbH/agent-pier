import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { manualTimers } from "../helpers/manual-timers.js";
import { memoryDeviceSource } from "../helpers/memory-device-source.js";
import { DeviceService } from "../../server/features/devices/device-service.js";
import {
  assertSource,
  deviceError,
} from "../../server/features/devices/device-source.js";
import { writeDeviceSettings } from "../../server/features/devices/device-settings.js";

// The device service over two sources: AgentPier's emulators, which count toward
// the limits, and the phones of a bridge, which do not and whose state follows
// their presence.
const image = "android-36-google_apis-r7";
const owner = { kind: "owner" };
const session = { kind: "session", id: "s1", name: "Fix login" };

// An adb call that runs until its signal aborts, as a killed adb does.
const hanging = (_record, _args, { signal } = {}) =>
  new Promise((_, reject) =>
    signal?.addEventListener("abort", () =>
      reject(Object.assign(Error("cancelled"), { code: "DEVICE_ADB_CANCELLED" })),
    ),
  );

function fixture(t, { settings, grants = [] } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-sources-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  if (settings) writeDeviceSettings(dataDir, settings);
  const clock = manualTimers();
  const sdk = {
    reason: null,
    available: () => sdk.reason,
    manifest: { image: { id: image } },
  };
  const emulators = memoryDeviceSource({ image, sdk });
  const phones = memoryDeviceSource({ image, counted: false, kind: "phone" });
  const simulators = memoryDeviceSource({ counted: false, kind: "simulator" });
  const audited = [];
  const service = new DeviceService({
    dataDir,
    sdk,
    sources: { emulator: emulators, bridge: phones, simulator: simulators },
    now: clock.now,
    timers: clock.timers,
    audit: (entry) => audited.push(entry),
  });
  service.registerGrants("session", (id) =>
    grants.filter((grant) => grant.kind === "session" && grant.id === id),
  );
  service.registerGrants("agent", (id) =>
    grants.filter((grant) => grant.kind === "agent" && grant.id === id),
  );
  let number = 0;
  const phone = (online = true) => {
    number++;
    const record = service.store.addPhone({
      name: `Phone ${number}`,
      bridgeId: "b-000000000001",
      identity: `SERIAL${number}`,
      model: "Pixel 8",
    });
    if (online) phones.present(record.id, { online: true });
    return record;
  };
  const emulator = (name) =>
    service.create({ name, creator: { kind: "owner", name: "" } });
  // An iOS Simulator of a Mac: found there (`owned: false`) or created by
  // AgentPier, there and booted (`state`) or not.
  const simulator = ({
    owned = false,
    online = true,
    state = "running",
    bridge,
  } = {}) => {
    number++;
    const record = service.store.addSimulator({
      name: `iPhone ${number}`,
      creator: { kind: "owner" },
      bridgeId: bridge ?? "b-000000000001",
      udid: `UDID-${number}`,
      owned,
    });
    if (online) simulators.present(record.id, { online: true, state });
    return record;
  };
  return {
    dataDir,
    clock,
    emulators,
    phones,
    simulators,
    sdk,
    service,
    audited,
    phone,
    emulator,
    simulator,
  };
}

test("a phone does not take a running slot", async (t) => {
  const { service, phone, emulator } = fixture(t, {
    settings: { maxDevices: 2, maxRunning: 1 },
  });
  const pixel = phone();
  const running = await emulator("Running");
  await service.startDevice(running.id, { caller: owner });
  const answer = await service.adb(pixel.id, ["shell", "echo", "hi"], { caller: owner });
  assert.equal(answer.stdout, "shell echo hi\n");
  assert.deepEqual(
    service.running().map(({ id }) => id),
    [running.id],
  );
  assert.equal(service.device(pixel.id).state, "running");
  assert.deepEqual(service.view().counts, { total: 1, running: 1, phones: 1 });
  assert.equal(service.inUse(), true);
  await service.stopDevice(running.id, { caller: owner });
  // A phone that is there does not keep the SDK from changing.
  assert.equal(service.inUse(), false);
});

test("the idle sweep never stops a phone", async (t) => {
  const { clock, service, phones, phone, emulator } = fixture(t);
  const pixel = phone();
  const idle = await emulator("Idle");
  await service.startDevice(idle.id, { caller: owner });
  await service.adb(pixel.id, ["shell", "true"], { caller: owner });
  await clock.advance(service.idleMs + 1);
  await service.sweep();
  assert.equal(service.device(idle.id).state, "stopped");
  assert.equal(service.device(pixel.id).state, "running");
  assert.deepEqual(phones.calls("stop"), []);
});

test("availability is the device's source's", async (t) => {
  const { sdk, service, phone, emulator } = fixture(t);
  const made = await emulator("Made before");
  sdk.reason = "DEVICES_NOT_INSTALLED";
  const pixel = phone();
  assert.deepEqual(
    await service
      .adb(pixel.id, ["shell", "true"], { caller: owner })
      .then(({ code }) => code),
    0,
  );
  await assert.rejects(service.adb(made.id, ["shell", "true"], { caller: owner }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICES_NOT_INSTALLED",
  });
  // The view's availability stays the emulators': the install card keeps its meaning.
  assert.deepEqual(service.view().availability, {
    available: false,
    reason: "DEVICES_NOT_INSTALLED",
  });
  assert.equal(service.availabilityOf(service.store.get(pixel.id)), null);
  assert.equal(
    service.availabilityOf(service.store.get(made.id)),
    "DEVICES_NOT_INSTALLED",
  );
  assert.equal(service.isPhone(pixel.id), true);
  assert.equal(service.isPhone(made.id), false);
  assert.equal(service.isPhone("d-000000000000"), false);
});

test("removeAll removes emulators only", async (t) => {
  const { service, phones, emulators, phone, emulator } = fixture(t);
  const pixel = phone();
  const made = await emulator("Made");
  // A call on a phone that waits does not hold up an uninstall.
  phones.gates.exec = hanging;
  service.adb(pixel.id, ["shell", "sleep"], { caller: owner }).catch(() => {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(service.imagesInUse(), [image]);
  await service.removeAll();
  assert.deepEqual(
    service.store.list().map(({ id }) => id),
    [pixel.id],
  );
  assert.deepEqual(emulators.calls("remove"), [made.id]);
  assert.deepEqual(phones.calls("remove"), []);
  assert.deepEqual(service.imagesInUse(), []);
});

test("create counts emulators only toward maxDevices", async (t) => {
  const { service, phone, emulator } = fixture(t, {
    settings: { maxDevices: 1, maxRunning: 1 },
  });
  phone();
  phone(false);
  await emulator("First");
  await assert.rejects(emulator("Second"), { code: "DEVICE_LIMIT_TOTAL" });
  assert.deepEqual(service.view().counts, { total: 1, running: 0, phones: 2 });
});

test("presence drives a phone's state", async (t) => {
  const grants = [];
  const { service, phones, phone } = fixture(t, { grants });
  const pixel = phone(false);
  grants.push({ kind: "session", id: "s1", deviceId: pixel.id, manage: false });
  const view = () => service.device(pixel.id);
  assert.equal(view().state, "stopped");
  assert.equal(view().presence, null);
  phones.present(pixel.id, { online: true });
  assert.equal(view().state, "running");
  assert.deepEqual(view().presence, { online: true, reason: null });
  // A call that runs when the computer goes away ends at once.
  phones.gates.exec = hanging;
  const waiting = service.adb(pixel.id, ["shell", "sleep", "60"], { caller: session });
  const queued = service.adb(pixel.id, ["shell", "true"], { caller: owner });
  await new Promise((resolve) => setImmediate(resolve));
  phones.present(pixel.id, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  assert.equal(view().state, "stopped");
  assert.deepEqual(view().presence, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  const offline = { code: "DEVICE_UNAVAILABLE", reason: "DEVICE_BRIDGE_OFFLINE" };
  await assert.rejects(waiting, offline);
  await assert.rejects(queued, offline);
  await assert.rejects(
    service.adb(pixel.id, ["shell", "true"], { caller: owner }),
    offline,
  );
  // Back again: the same device, the same id.
  phones.gates.exec = null;
  phones.present(pixel.id, { online: true });
  assert.equal(
    (await service.adb(pixel.id, ["shell", "true"], { caller: owner })).code,
    0,
  );
  // Presence of a device without a record changes nothing.
  phones.present("d-000000000000", { online: true });
});

test("an owner's call on a phone also ends when the phone goes away", async (t) => {
  const { service, phones, phone } = fixture(t);
  const pixel = phone();
  phones.gates.exec = hanging;
  const call = service.adb(pixel.id, ["shell", "sleep"], { caller: owner });
  await new Promise((resolve) => setImmediate(resolve));
  phones.present(pixel.id, { online: false, reason: "DEVICE_PHONE_DISCONNECTED" });
  await assert.rejects(call, {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_PHONE_DISCONNECTED",
  });
});

test("an owner hold ends with reason offline when the phone goes away", async (t) => {
  const fixtureGrants = [];
  const { service, phones, phone } = fixture(t, { grants: fixtureGrants });
  const pixel = phone();
  fixtureGrants.push({ kind: "session", id: "s1", deviceId: pixel.id, manage: false });
  const ended = [];
  service.hold(pixel.id, {
    ms: 60000,
    onEnd: (reason, waiting) => ended.push([reason, waiting]),
  });
  await assert.rejects(service.adb(pixel.id, ["shell", "true"], { caller: session }), {
    code: "DEVICE_HELD",
  });
  phones.present(pixel.id, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  assert.deepEqual(
    ended.map(([reason, waiting]) => [
      reason,
      waiting.map(({ kind, id }) => `${kind}:${id}`),
    ]),
    [["offline", ["session:s1"]]],
  );
  assert.equal(service.heldUntil(pixel.id), null);
});

test("stopDevice on a phone is a no-op and startDevice refuses with the presence reason", async (t) => {
  const { service, phones, phone } = fixture(t);
  const pixel = phone();
  assert.equal((await service.stopDevice(pixel.id, { caller: owner })).state, "running");
  assert.deepEqual(phones.calls("stop"), []);
  phones.present(pixel.id, { online: false, reason: "DEVICE_PHONE_UNAUTHORIZED" });
  await assert.rejects(service.startDevice(pixel.id, { caller: owner }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_PHONE_UNAUTHORIZED",
  });
  // A refused start leaves the phone stopped, not failed.
  assert.equal(service.device(pixel.id).state, "stopped");
  assert.equal(service.device(pixel.id).failure, null);
  phones.present(pixel.id, { online: true });
  assert.equal((await service.startDevice(pixel.id, { caller: owner })).state, "running");
});

test("a phone's view says what it is and where", async (t) => {
  const { service, phone, emulator } = fixture(t);
  const pixel = phone();
  const made = await emulator("Made");
  const views = Object.fromEntries(service.view().devices.map((view) => [view.id, view]));
  const pick = ({ kind, platform, place, presence, image: shown, source }) => ({
    kind,
    platform,
    place,
    presence,
    image: shown,
    source,
  });
  assert.deepEqual(pick(views[pixel.id]), {
    kind: "phone",
    platform: "android",
    // The fake source names no computer.
    place: { kind: "bridge", id: "b-000000000001", name: null },
    presence: { online: true, reason: null },
    image: null,
    source: "bridge",
  });
  assert.deepEqual(pick(views[made.id]), {
    kind: "emulator",
    platform: "android",
    place: { kind: "host" },
    presence: null,
    image: { id: image, current: true },
    source: "emulator",
  });
});

test("a source says whether its devices count and whether it manages them", () => {
  const source = memoryDeviceSource();
  assert.equal(assertSource(source), source);
  delete source.counted;
  assert.throws(() => assertSource(source), /lacks: counted/);
  const other = memoryDeviceSource();
  delete other.managed;
  assert.throws(() => assertSource(other), /lacks: managed/);
});

test("reset of a phone refuses with DEVICE_NOT_SUPPORTED, even for the owner", async (t) => {
  const { service, phones, phone } = fixture(t);
  const pixel = phone();
  await assert.rejects(service.reset(pixel.id, { caller: owner }), {
    code: "DEVICE_NOT_SUPPORTED",
    action: "reset",
    status: 409,
  });
  assert.deepEqual(phones.calls("reset"), []);
  assert.equal(service.device(pixel.id).operation, null);
});

test("the owner's delete forgets a phone and nothing reaches the source", async (t) => {
  const { service, phones, phone, audited } = fixture(t);
  const pixel = phone();
  const removed = [];
  service.onRemoved((id) => removed.push(id));
  await service.remove(pixel.id, { caller: owner });
  assert.deepEqual(removed, [pixel.id]);
  assert.throws(() => service.device(pixel.id), { code: "DEVICE_NOT_FOUND" });
  assert.deepEqual(phones.calls("remove"), []);
  assert.deepEqual(phones.calls("stop"), []);
  assert.deepEqual(audited.at(-1), {
    action: "device.forgotten",
    device: { id: pixel.id, name: pixel.name },
    caller: { kind: "owner" },
  });
});

test("an agent's delete of a phone refuses with DEVICE_NOT_SUPPORTED", async (t) => {
  const grants = [];
  const { service, phone } = fixture(t, { grants });
  const pixel = phone();
  const unassigned = phone();
  grants.push({ kind: "agent", id: "a1", deviceId: pixel.id, manage: true });
  const agent = { kind: "agent", id: "a1" };
  // Before the permission: the refusal names the cause, even without a grant.
  for (const id of [pixel.id, unassigned.id]) {
    await assert.rejects(service.remove(id, { caller: agent }), {
      code: "DEVICE_NOT_SUPPORTED",
      action: "delete",
    });
    await assert.rejects(service.reset(id, { caller: agent }), {
      code: "DEVICE_NOT_SUPPORTED",
      action: "reset",
    });
  }
  assert.equal(service.store.list().length, 2);
  // A grant for a phone is for use only, whatever it says.
  assert.deepEqual(service.permission(agent, pixel.id), { use: true, manage: false });
  assert.deepEqual(
    service.devicesFor(agent).map(({ id, manage }) => [id, manage]),
    [[pixel.id, false]],
  );
});

test("nothing creates a device on a source of phones", async (t) => {
  const { service, phones } = fixture(t);
  await assert.rejects(
    service.create({ name: "Phone", creator: { kind: "owner" }, source: "bridge" }),
    { code: "DEVICE_NOT_SUPPORTED", action: "create" },
  );
  assert.deepEqual(phones.calls("create"), []);
  assert.deepEqual(service.store.list(), []);
});

test("a phone the source has not reported yet is booted without a running slot", async (t) => {
  const { service, phones, phone, emulator } = fixture(t, {
    settings: { maxDevices: 2, maxRunning: 1 },
  });
  const pixel = phone(false);
  const busy = await emulator("Busy");
  await service.startDevice(busy.id, { caller: owner });
  // The emulator is in use: a start that needed a slot would be refused.
  await service.adb(busy.id, ["shell", "true"], { caller: owner });
  phones.present(pixel.id, { online: true }, { tell: false });
  assert.equal(service.device(pixel.id).state, "stopped");
  const answer = await service.adb(pixel.id, ["shell", "true"], { caller: owner });
  assert.equal(answer.code, 0);
  assert.deepEqual(phones.calls("start"), [pixel.id]);
  assert.equal(service.device(pixel.id).state, "running");
  assert.equal(service.device(busy.id).state, "running");
  assert.deepEqual(
    service.running().map(({ id }) => id),
    [busy.id],
  );
});

test("a phone that is not there is refused by its boot and stays stopped, not failed", async (t) => {
  const { service, phones, phone } = fixture(t);
  const pixel = phone(false);
  phones.present(
    pixel.id,
    { online: false, reason: "DEVICE_PHONE_UNAUTHORIZED" },
    { tell: false },
  );
  await assert.rejects(service.adb(pixel.id, ["shell", "true"], { caller: owner }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_PHONE_UNAUTHORIZED",
  });
  assert.deepEqual(
    [service.device(pixel.id).state, service.device(pixel.id).failure],
    ["stopped", null],
  );
  // The source refused the start itself (its reason changed after the check).
  phones.present(pixel.id, { online: true }, { tell: false });
  phones.gates.start = async () => {
    throw Object.assign(Error("gone"), { code: "DEVICE_ADB_FAILED", status: 409 });
  };
  await assert.rejects(service.adb(pixel.id, ["shell", "true"], { caller: owner }), {
    code: "DEVICE_ADB_FAILED",
  });
  assert.deepEqual(
    [service.device(pixel.id).state, service.device(pixel.id).failure],
    ["stopped", null],
  );
});

test("a phone that goes away while it boots is not left running", async (t) => {
  const { service, phones, phone } = fixture(t);
  const pixel = phone(false);
  phones.present(pixel.id, { online: true }, { tell: false });
  let release;
  phones.gates.start = () => new Promise((resolve) => (release = resolve));
  const call = service.adb(pixel.id, ["shell", "true"], { caller: owner });
  await new Promise((resolve) => setImmediate(resolve));
  phones.present(pixel.id, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  release();
  await assert.rejects(call, {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
  assert.equal(service.device(pixel.id).state, "stopped");
  assert.deepEqual(service.device(pixel.id).presence, {
    online: false,
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
  assert.deepEqual(
    phones.log.filter(([call]) => call === "exec"),
    [],
  );
});

test("a phone record is never removed through a source, even one that counts", async (t) => {
  const { service, emulators, phone } = fixture(t);
  // A phone whose record names a source that counts (as a hand-edited file could).
  const pixel = phone();
  service.store.devices.find((record) => record.id === pixel.id).source = "emulator";
  await assert.rejects(service.reset(pixel.id, { caller: owner }), {
    code: "DEVICE_NOT_SUPPORTED",
  });
  await service.remove(pixel.id, { caller: owner });
  assert.deepEqual(emulators.calls("remove"), []);
});

test("an emulator record is removed with its files, even when its source is not counted", async (t) => {
  const { service, emulators, emulator } = fixture(t);
  const made = await emulator("Made");
  emulators.counted = false;
  await service.remove(made.id, { caller: owner });
  assert.deepEqual(emulators.calls("remove"), [made.id]);
});

test("forgetBridge forgets every phone of a bridge the way a delete does", async (t) => {
  const grants = [];
  const { service, phones, phone, emulator, audited } = fixture(t, { grants });
  const first = phone();
  const second = phone(false);
  const made = await emulator("Made");
  const other = service.store.addPhone({
    name: "Elsewhere",
    bridgeId: "b-000000000002",
    identity: "OTHER",
  });
  grants.push({ kind: "session", id: "s1", deviceId: first.id, manage: false });
  const removed = [];
  service.onRemoved((id) => removed.push(id));
  const ended = [];
  service.hold(first.id, { ms: 60000, onEnd: (reason) => ended.push(reason) });
  phones.gates.exec = hanging;
  const running = service.adb(first.id, ["shell", "sleep"], { caller: owner });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    service.forgetBridge("b-000000000001").sort(),
    [first.id, second.id].sort(),
  );
  await assert.rejects(running, {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_UNPAIRED",
  });
  assert.deepEqual(removed.sort(), [first.id, second.id].sort());
  assert.deepEqual(ended, ["removed"]);
  assert.deepEqual(
    service.store
      .list()
      .map(({ id }) => id)
      .sort(),
    [made.id, other.id].sort(),
  );
  assert.equal(service.runtimes.has(first.id), false);
  assert.deepEqual(
    audited
      .filter(({ action }) => action === "device.forgotten")
      .map(({ device }) => device.id)
      .sort(),
    [first.id, second.id].sort(),
  );
  assert.deepEqual(phones.calls("remove"), []);
  assert.deepEqual(service.forgetBridge("b-000000000009"), []);
});

test("a caller reaches a device while the SDK can run one or it may use a phone", async (t) => {
  const grants = [];
  const { service, sdk, phone } = fixture(t, { grants });
  assert.equal(service.reachable(), null);
  assert.equal(service.reachable(session), null);
  sdk.reason = "DEVICES_NOT_INSTALLED";
  // Emulators only: the SDK's reason, as before.
  assert.equal(service.reachable(), "DEVICES_NOT_INSTALLED");
  assert.equal(service.reachable(session), "DEVICES_NOT_INSTALLED");
  const pixel = phone(false);
  // Any phone makes the host's tools reachable; a caller needs one it may use.
  assert.equal(service.reachable(), null);
  assert.equal(service.reachable(session), "DEVICES_NOT_INSTALLED");
  assert.equal(service.reachable(owner), null);
  grants.push({ kind: "session", id: "s1", deviceId: pixel.id, manage: false });
  // Whether the phone is there is the call's question, not the gate's.
  assert.equal(service.reachable(session), null);
});

test("source.admit refuses a start with DEVICE_LIMIT_RUNNING and the start does not reach the source", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const iphone = simulator({ owned: true, state: "stopped" });
  assert.equal(service.device(iphone.id).state, "stopped");
  simulators.refuse = (record, intent) => {
    if (intent === "start")
      throw deviceError("DEVICE_LIMIT_RUNNING", { place: record.bridge.id });
  };
  await assert.rejects(service.startDevice(iphone.id, { caller: owner }), {
    code: "DEVICE_LIMIT_RUNNING",
    place: "b-000000000001",
  });
  assert.deepEqual(simulators.calls("start"), []);
  assert.deepEqual(
    [service.device(iphone.id).state, service.device(iphone.id).failure],
    ["stopped", null],
  );
  // Admitted, it boots, and takes no host slot.
  simulators.refuse = null;
  await service.startDevice(iphone.id, { caller: owner });
  assert.deepEqual(simulators.calls("start"), [iphone.id]);
  assert.equal(service.device(iphone.id).state, "running");
  assert.deepEqual(service.running(), []);
  const [intent, id, context] = simulators.admitted.at(-1);
  assert.deepEqual([intent, id], ["start", iphone.id]);
  assert.deepEqual(
    context.devices.map(({ record, state }) => [record.id, state]),
    [[iphone.id, "stopped"]],
  );
});

test("two starts are admitted one after the other, each seeing the other's boot", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const first = simulator({ owned: true, state: "stopped" });
  const second = simulator({ owned: true, state: "stopped" });
  simulators.refuse = (_record, intent, { devices }) => {
    const live = devices.filter(({ state }) => ["starting", "running"].includes(state));
    if (intent === "start" && live.length >= 1) throw deviceError("DEVICE_LIMIT_RUNNING");
  };
  let release;
  simulators.gates.start = () => new Promise((resolve) => (release = resolve));
  const booting = service.startDevice(first.id, { caller: owner });
  const refused = service.startDevice(second.id, { caller: owner });
  await assert.rejects(refused, { code: "DEVICE_LIMIT_RUNNING" });
  release();
  await booting;
  assert.deepEqual(simulators.calls("start"), [first.id]);
});

test("a simulator that fails to boot while it is there is failed, and stopped when it is gone", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const iphone = simulator({ owned: true, state: "stopped" });
  simulators.gates.start = async () => {
    throw deviceError("DEVICE_BOOT_TIMEOUT");
  };
  await assert.rejects(service.startDevice(iphone.id, { caller: owner }), {
    code: "DEVICE_BOOT_TIMEOUT",
  });
  assert.equal(service.device(iphone.id).state, "failed");
  assert.equal(service.device(iphone.id).failure.code, "DEVICE_BOOT_TIMEOUT");
  simulators.present(
    iphone.id,
    { online: false, reason: "DEVICE_SIMULATOR_MISSING" },
    { tell: false },
  );
  await assert.rejects(service.startDevice(iphone.id, { caller: owner }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_SIMULATOR_MISSING",
  });
});

test("stopDevice shuts a simulator down, found or owned", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const found = simulator();
  await service.adb(found.id, ["noop"], { caller: owner });
  await service.stopDevice(found.id, { caller: owner });
  assert.deepEqual(simulators.calls("stop"), [found.id]);
  assert.equal(service.device(found.id).state, "stopped");
});

test("the idle sweep stops an owned simulator and never a found one", async (t) => {
  const { clock, service, simulators, simulator } = fixture(t);
  const owned = simulator({ owned: true, state: "stopped" });
  const found = simulator({ state: "stopped" });
  await service.startDevice(owned.id, { caller: owner });
  await service.startDevice(found.id, { caller: owner });
  await clock.advance(service.idleMs + 1);
  await service.sweep();
  assert.equal(service.device(owned.id).state, "stopped");
  assert.equal(service.device(found.id).state, "running");
  assert.deepEqual(simulators.calls("stop"), [owned.id]);
});

test("presence with state stopped keeps an online simulator stopped, and with state running makes it running", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const iphone = simulator({ state: "stopped" });
  assert.deepEqual(
    [service.device(iphone.id).state, service.device(iphone.id).presence],
    ["stopped", { online: true, reason: null }],
  );
  simulators.present(iphone.id, { online: true, state: "running" });
  assert.equal(service.device(iphone.id).state, "running");
  simulators.present(iphone.id, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  assert.equal(service.device(iphone.id).state, "stopped");
  // Without a state, presence alone is what it was for a phone: there is running.
  simulators.present(iphone.id, { online: true });
  assert.equal(service.device(iphone.id).state, "running");
});

test("a call that runs when the simulator is shut down outside AgentPier ends with DEVICE_NOT_RUNNING", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const iphone = simulator();
  simulators.gates.exec = hanging;
  const running = service.adb(iphone.id, ["sleep"], { caller: owner });
  await new Promise((resolve) => setImmediate(resolve));
  simulators.present(iphone.id, { online: true, state: "stopped" });
  await assert.rejects(running, { code: "DEVICE_NOT_RUNNING" });
  assert.equal(service.device(iphone.id).state, "stopped");
});

test("presence during a boot of AgentPier's own does not undo it", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const iphone = simulator({ owned: true, state: "stopped" });
  let release;
  simulators.gates.start = () => new Promise((resolve) => (release = resolve));
  const booting = service.startDevice(iphone.id, { caller: owner });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.device(iphone.id).state, "starting");
  // The bridge's poll still sees it shut down.
  simulators.present(iphone.id, { online: true, state: "stopped" }, { tell: false });
  simulators.onPresence(iphone.id, { online: true, reason: null, state: "stopped" });
  assert.equal(service.device(iphone.id).state, "starting");
  release();
  await booting;
  assert.equal(service.device(iphone.id).state, "running");
});

test("a grant with manage true on a found simulator gives manage false, on an owned one manage true", async (t) => {
  const grants = [];
  const { service, simulators, simulator } = fixture(t, { grants });
  const found = simulator();
  const owned = simulator({ owned: true });
  const agent = { kind: "agent", id: "a1" };
  for (const device of [found, owned])
    grants.push({ kind: "agent", id: "a1", deviceId: device.id, manage: true });
  assert.deepEqual(service.permission(agent, found.id), { use: true, manage: false });
  assert.deepEqual(service.permission(agent, owned.id), { use: true, manage: true });
  assert.equal(service.manageable(found.id), false);
  assert.equal(service.manageable(owned.id), true);
  assert.equal(service.platformOf(found.id), "ios");
  // Nobody resets or deletes a found simulator; only the owner forgets it.
  await assert.rejects(service.reset(found.id, { caller: agent }), {
    code: "DEVICE_NOT_SUPPORTED",
    action: "reset",
  });
  await assert.rejects(service.reset(found.id, { caller: owner }), {
    code: "DEVICE_NOT_SUPPORTED",
  });
  await assert.rejects(service.remove(found.id, { caller: agent }), {
    code: "DEVICE_NOT_SUPPORTED",
    action: "delete",
  });
  await service.remove(found.id, { caller: owner });
  assert.throws(() => service.device(found.id), { code: "DEVICE_NOT_FOUND" });
  assert.deepEqual(simulators.calls("remove"), []);
  assert.deepEqual(simulators.calls("reset"), []);
  // An owned one is erased and deleted through its source.
  await service.reset(owned.id, { caller: agent });
  assert.deepEqual(simulators.calls("reset"), [owned.id]);
  await service.remove(owned.id, { caller: agent });
  assert.deepEqual(simulators.calls("remove"), [owned.id]);
});

test("manageable and platformOf read the record", async (t) => {
  const { service, phone, emulator } = fixture(t);
  const pixel = phone();
  const made = await emulator("Made");
  assert.equal(service.manageable(pixel.id), false);
  assert.equal(service.manageable(made.id), true);
  // A device that is not there is no reason to keep a grant from managing it.
  assert.equal(service.manageable("d-000000000000"), true);
  assert.equal(service.platformOf(made.id), "android");
  assert.equal(service.platformOf(pixel.id), "android");
  assert.throws(() => service.platformOf("d-000000000000"), { code: "DEVICE_NOT_FOUND" });
});

test("forgetBridge and bridgeActivity cover a bridge's simulators", async (t) => {
  const { service, simulators, phone, simulator } = fixture(t);
  const pixel = phone();
  const iphone = simulator({ owned: true });
  const elsewhere = simulator({ bridge: "b-000000000002" });
  assert.deepEqual(
    service
      .bridgeActivity("b-000000000001")
      .map(({ id }) => id)
      .sort(),
    [pixel.id, iphone.id].sort(),
  );
  assert.deepEqual(
    service.forgetBridge("b-000000000001").sort(),
    [pixel.id, iphone.id].sort(),
  );
  // Nothing reaches the Mac: what AgentPier created there stays.
  assert.deepEqual(simulators.calls("remove"), []);
  assert.deepEqual(
    service.store.list().map(({ id }) => id),
    [elsewhere.id],
  );
});

test("a simulator makes the tools reachable as a phone does", async (t) => {
  const { service, sdk, simulator } = fixture(t);
  sdk.reason = "DEVICES_NOT_INSTALLED";
  assert.equal(service.reachable(), "DEVICES_NOT_INSTALLED");
  simulator({ online: false });
  assert.equal(service.reachable(), null);
  assert.equal(service.reachable(session), "DEVICES_NOT_INSTALLED");
});

test("the idle sweep leaves an owned simulator alone that was booted outside AgentPier", async (t) => {
  const { clock, service, simulators, simulator } = fixture(t);
  const iphone = simulator({ owned: true, state: "stopped" });
  await clock.advance(service.idleMs + 1);
  // The owner boots it in Simulator.app: that is use of it, and not AgentPier's boot.
  simulators.present(iphone.id, { online: true, state: "running" });
  assert.equal(service.device(iphone.id).lastUsedAt, clock.now());
  await clock.advance(service.idleMs + 1);
  await service.sweep();
  assert.equal(service.device(iphone.id).state, "running");
  assert.deepEqual(simulators.calls("stop"), []);
  // One AgentPier booted is stopped when idle, until it is booted outside again.
  simulators.present(iphone.id, { online: true, state: "stopped" });
  await service.startDevice(iphone.id, { caller: owner });
  simulators.present(iphone.id, { online: true, state: "stopped" });
  simulators.present(iphone.id, { online: true, state: "running" });
  await clock.advance(service.idleMs + 1);
  await service.sweep();
  assert.deepEqual(simulators.calls("stop"), []);
  // A report of the same state after AgentPier's own boot keeps it AgentPier's.
  await service.stopDevice(iphone.id, { caller: owner });
  await service.startDevice(iphone.id, { caller: owner });
  simulators.present(iphone.id, { online: true, state: "running" });
  await clock.advance(service.idleMs + 1);
  await service.sweep();
  assert.deepEqual(simulators.calls("stop"), [iphone.id, iphone.id]);
  assert.equal(service.device(iphone.id).state, "stopped");
});

test("a presence that arrives during a boot that fails is applied when the boot ends", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const iphone = simulator({ owned: true, state: "stopped" });
  let fail;
  simulators.gates.start = () => new Promise((_, reject) => (fail = reject));
  const booting = service.startDevice(iphone.id, { caller: owner });
  await new Promise((resolve) => setImmediate(resolve));
  // The simulator came up after all; the bridge reports it once, on the change.
  simulators.onPresence(iphone.id, { online: true, reason: null, state: "running" });
  assert.equal(service.device(iphone.id).state, "starting");
  fail(deviceError("DEVICE_BOOT_TIMEOUT"));
  await assert.rejects(booting, { code: "DEVICE_BOOT_TIMEOUT" });
  assert.deepEqual(
    [service.device(iphone.id).state, service.device(iphone.id).failure],
    ["running", null],
  );
  // It was AgentPier's boot: it stops when idle.
  await service.stopDevice(iphone.id, { caller: owner });
  assert.equal(service.device(iphone.id).state, "stopped");
});

test("a presence that arrives during a reset that fails is applied when the reset ends", async (t) => {
  const { service, simulators, simulator } = fixture(t);
  const iphone = simulator({ owned: true, state: "running" });
  await service.adb(iphone.id, ["noop"], { caller: owner }).catch(() => {});
  let fail;
  simulators.gates.stop = () => new Promise((_, reject) => (fail = reject));
  const resetting = service.reset(iphone.id, { caller: owner });
  await new Promise((resolve) => setImmediate(resolve));
  simulators.onPresence(iphone.id, { online: true, reason: null, state: "stopped" });
  fail(deviceError("DEVICE_STOP_FAILED"));
  await assert.rejects(resetting, { code: "DEVICE_STOP_FAILED" });
  assert.equal(service.device(iphone.id).state, "stopped");
});

test("an owned simulator AgentPier booted is still idle-stopped after its Mac was offline", async (t) => {
  const { clock, service, simulators, simulator } = fixture(t);
  const iphone = simulator({ owned: true, state: "stopped" });
  await service.startDevice(iphone.id, { caller: owner });
  simulators.present(iphone.id, { online: true, state: "running" });
  simulators.present(iphone.id, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  assert.equal(service.device(iphone.id).state, "stopped");
  simulators.present(iphone.id, { online: true, state: "running" });
  assert.equal(service.device(iphone.id).state, "running");
  await clock.advance(service.idleMs + 1);
  await service.sweep();
  assert.deepEqual(simulators.calls("stop"), [iphone.id]);
  // A Mac that comes back with it shut down meanwhile: that was outside AgentPier.
  await service.startDevice(iphone.id, { caller: owner });
  simulators.present(iphone.id, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  simulators.present(iphone.id, { online: true, state: "stopped" });
  simulators.present(iphone.id, { online: true, state: "running" });
  await clock.advance(service.idleMs + 1);
  await service.sweep();
  assert.deepEqual(simulators.calls("stop"), [iphone.id]);
});

test("after a restart an owned simulator found running is AgentPier's, a found one is not", async (t) => {
  const { clock, service, simulators, simulator } = fixture(t);
  // The Mac's first report since this process started, while the bridge was away.
  const owned = simulator({ owned: true, online: false });
  const found = simulator({ online: false });
  simulators.present(owned.id, { online: false, reason: "DEVICE_BRIDGE_OFFLINE" });
  simulators.present(owned.id, { online: true, state: "running" });
  simulators.present(found.id, { online: true, state: "running" });
  await clock.advance(service.idleMs + 1);
  await service.sweep();
  assert.deepEqual(simulators.calls("stop"), [owned.id]);
  assert.equal(service.device(found.id).state, "running");
});
