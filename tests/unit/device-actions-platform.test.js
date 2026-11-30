import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { manualTimers } from "../helpers/manual-timers.js";
import { memoryDeviceSource } from "../helpers/memory-device-source.js";
import { memoryIosSource } from "../helpers/memory-ios-source.js";
import {
  ACTIONS,
  DeviceActions,
  handlerFor,
} from "../../server/features/devices/device-actions.js";
import { DeviceService } from "../../server/features/devices/device-service.js";
import { deviceToolMessage } from "../../server/features/devices/device-tool-messages.js";
import { deviceTransport } from "../../server/features/devices/device-transport.js";
import { iosActions } from "../../server/features/devices/ios/ios-actions.js";

// Device actions chosen by the device's platform (device-actions.js): an iOS device
// gets the iOS handler of an action where there is one, everything else the shared
// one; an iOS operation goes through the device's queue like an adb call.
const image = "android-36-google_apis-r7";
const caller = { kind: "session", id: "s1", name: "web checkout" };
const owner = { kind: "owner" };
const turn = () => new Promise((resolve) => setImmediate(resolve));

function fixture(t, { ios } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-platform-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const clock = manualTimers();
  const sdk = { available: () => null, manifest: { image: { id: image } } };
  const emulators = memoryDeviceSource({ image, sdk });
  const simulators = memoryIosSource();
  const service = new DeviceService({
    dataDir,
    sdk,
    sources: { emulator: emulators, simulator: simulators },
    now: clock.now,
    timers: clock.timers,
  });
  const granted = [];
  service.registerGrants("session", (id) => (id === caller.id ? granted : []));
  const actions = new DeviceActions({
    devices: service,
    dataDir,
    ...(ios && { ios }),
  });
  const iphone = service.store.addSimulator({
    name: "iPhone",
    creator: owner,
    bridgeId: "b-000000000001",
    udid: "UDID-1",
    owned: false,
  });
  simulators.present(iphone.id, { online: true, state: "running" });
  granted.push({ deviceId: iphone.id, manage: false });
  const emulator = async () => {
    const made = await service.create({ name: "Pixel", creator: owner });
    granted.push({ deviceId: made.id, manage: false });
    return made;
  };
  const run = (action, input) => actions.run(action, input, { caller });
  return { service, emulators, simulators, actions, iphone, emulator, run };
}

test("device_shell on an iOS device refuses DEVICE_NOT_SUPPORTED with action shell-ios and runs nothing", async (t) => {
  const { simulators, iphone, run } = fixture(t);
  for (const device of [iphone.id, iphone.name])
    await assert.rejects(run("shell", { device, command: "ls" }), {
      code: "DEVICE_NOT_SUPPORTED",
      action: "shell-ios",
      status: 409,
    });
  assert.deepEqual(
    simulators.log.filter(([call]) => ["exec", "ios", "start"].includes(call)),
    [],
  );
});

test('deviceToolMessage("DEVICE_NOT_SUPPORTED", { action: "shell-ios" }) names device_logs, device_apps, device_push and device_open_url', () => {
  const session = deviceToolMessage({
    code: "DEVICE_NOT_SUPPORTED",
    action: "shell-ios",
  });
  assert.match(session, /^iOS has no shell\./);
  for (const tool of [
    "device_logs",
    "device_apps",
    "device_push",
    "device_pull",
    "device_open_url",
    "device_app_launch",
  ])
    assert.match(session, new RegExp(tool));
  const agent = deviceToolMessage(
    { code: "DEVICE_NOT_SUPPORTED", action: "shell-ios" },
    "agent",
  );
  assert.match(agent, /agentpier_device \(action logs\)/);
  assert.match(agent, /agentpier_device \(action open_url\)/);
  // Another action keeps the sentence of what a phone cannot do.
  assert.match(
    deviceToolMessage({ code: "DEVICE_NOT_SUPPORTED", action: "reset" }),
    /cannot be created, reset or deleted/,
  );
});

test("an Android device still runs the Android handlers", async (t) => {
  const { emulators, emulator, run } = fixture(t);
  const pixel = await emulator();
  const answer = await run("shell", { device: pixel.id, command: "echo hi" });
  assert.equal(answer.exitCode, 0);
  assert.deepEqual(
    emulators.log.filter(([call]) => call === "exec"),
    [["exec", pixel.id, "shell echo hi"]],
  );
});

test("handlerFor picks the iOS handler only for an iOS device and an action it has", () => {
  const own = { shell: () => "ios shell" };
  assert.equal(handlerFor("shell", "ios", own), own.shell);
  assert.notEqual(handlerFor("shell", "android", own), own.shell);
  assert.equal(handlerFor("logs", "android", own), handlerFor("logs", "android"));
  // On iOS an action without a handler of its own fails closed, never adb.
  assert.notEqual(handlerFor("logs", "ios", own), handlerFor("logs", "android"));
  assert.equal(handlerFor("nothing", "ios", own), null);
  // The lifecycle and the takeover are the same on every platform.
  for (const action of [
    "list",
    "create",
    "start",
    "stop",
    "reset",
    "delete",
    "request_takeover",
  ])
    assert.equal(
      handlerFor(action, "ios", { [action]: () => {} }),
      handlerFor(action, "android"),
    );
  // Every action but the shared ones has an iOS handler.
  assert.deepEqual(
    Object.keys(iosActions).sort(),
    ACTIONS.filter(
      (action) =>
        ![
          "list",
          "create",
          "start",
          "stop",
          "reset",
          "delete",
          "request_takeover",
        ].includes(action),
    ).sort(),
  );
});

test("an iOS call waits on the device queue and ends with DEVICE_HELD when the owner takes over", async (t) => {
  // An iOS handler that reads the screen through the bridge, as Part 5's will.
  const ios = {
    ...iosActions,
    screenshot: (input, call) =>
      call.ios(call.device(input.device).id, "screenshot", { format: "png" }),
  };
  const { service, simulators, iphone, run } = fixture(t, { ios });
  const signals = [];
  let release;
  simulators.gates.ios = (_record, _op, _args, { signal }) => {
    signals.push(signal);
    if (signals.length > 1) return undefined;
    return new Promise((resolve, reject) => {
      release = resolve;
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  };
  simulators.answers.screenshot = (args) => ({ format: args.format });
  const first = run("screenshot", { device: iphone.id });
  const second = run("screenshot", { device: iphone.id });
  await turn();
  // The second waits for the first on the device's queue.
  assert.deepEqual(simulators.ops(), [["screenshot", { format: "png" }]]);
  service.hold(iphone.id, { ms: 60000 });
  await assert.rejects(first, { code: "DEVICE_HELD" });
  await assert.rejects(second, { code: "DEVICE_HELD" });
  assert.equal(simulators.ops().length, 1);
  assert.equal(signals[0].aborted, true);
  release?.();
});

test("an iOS call that may run answers through the device's queue", async (t) => {
  const ios = {
    ...iosActions,
    apps: (input, call) => call.ios(call.device(input.device).id, "apps", {}),
  };
  const { simulators, iphone, run } = fixture(t, { ios });
  simulators.answers.apps = () => ({ apps: ["com.example.app"] });
  assert.deepEqual(await run("apps", { device: iphone.name }), {
    apps: ["com.example.app"],
  });
  assert.deepEqual(simulators.ops(), [["apps", {}]]);
});

test("the transport of a source with iOS operations binds them to the record and the signal", async () => {
  const source = memoryIosSource({ answers: { tap: (args) => args } });
  const record = { id: "d-000000000001" };
  const ended = new AbortController();
  const transport = deviceTransport(source, record, ended.signal);
  let seen;
  source.gates.ios = (_record, _op, _args, { signal }) => {
    seen = signal;
  };
  assert.deepEqual(await transport.ios("tap", { x: 1, y: 2 }), { x: 1, y: 2 });
  ended.abort();
  assert.equal(seen.aborted, true);
  assert.equal(typeof transport.iosStream, "function");
  // A source without them has none.
  const android = deviceTransport(memoryDeviceSource(), record);
  assert.equal(android.ios, null);
  assert.equal(android.iosStream, null);
});

test("an action without an iOS handler refuses on an iOS device and runs nothing", async (t) => {
  // Every action has one now; one added later without one fails closed.
  const { simulators, iphone, run } = fixture(t, { ios: { shell: iosActions.shell } });
  for (const [action, input] of [
    ["screenshot", {}],
    ["logs", {}],
    ["tap", { x: 1, y: 2 }],
    ["install", { path: "app.zip" }],
  ])
    await assert.rejects(run(action, { device: iphone.id, ...input }), {
      code: "DEVICE_NOT_SUPPORTED",
      action: `${action}-ios`,
    });
  assert.deepEqual(
    simulators.log.filter(([call]) => ["exec", "ios", "start"].includes(call)),
    [],
  );
  // A device the caller may not use is refused as such first.
  await assert.rejects(run("screenshot", { device: "d-000000000000" }), {
    code: "DEVICE_NOT_FOUND",
  });
});

test("DEVICE_NOT_SUPPORTED names what is missing: an iOS tool, a phone's limits, or the device", () => {
  assert.equal(
    deviceToolMessage({ code: "DEVICE_NOT_SUPPORTED", action: "screenshot-ios" }),
    "This tool is not available on iOS simulators yet.",
  );
  for (const action of ["create", "reset", "delete", undefined])
    assert.match(
      deviceToolMessage({ code: "DEVICE_NOT_SUPPORTED", action }),
      /cannot be created, reset or deleted/,
    );
  assert.equal(
    deviceToolMessage({ code: "DEVICE_NOT_SUPPORTED", action: "something" }),
    "This device does not support this action.",
  );
});

// The simulator source's Macs as simulator-placement.js reads them: two that can
// run simulators and one without Xcode.
function macs(source) {
  const capability = {
    runtimes: [
      {
        id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
        name: "iOS 26.5",
        version: "26.5",
      },
    ],
    deviceTypes: [
      {
        id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro",
        name: "iPhone 17 Pro",
        family: "iPhone",
      },
      {
        id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
        name: "iPhone 17",
        family: "iPhone",
      },
    ],
  };
  const bridges = [
    { id: "b-000000000001", name: "Studio" },
    { id: "b-000000000002", name: "Laptop" },
    { id: "b-000000000003", name: "Linux box" },
  ];
  const ready = new Set(["b-000000000001", "b-000000000002"]);
  source.bridges = { list: () => bridges };
  source.hub = {
    connection: (id) =>
      ready.has(id) ? { hello: { capabilities: { "ios-simulator": capability } } } : null,
  };
  source.placement = (bridgeId, { deviceType, runtime } = {}) => {
    if (!ready.has(bridgeId))
      throw Object.assign(Error("DEVICE_UNAVAILABLE"), {
        code: "DEVICE_UNAVAILABLE",
        reason: "DEVICE_BRIDGE_OFFLINE",
      });
    return {
      bridgeId,
      deviceType: deviceType ?? capability.deviceTypes[0].id,
      runtime: runtime ?? capability.runtimes[0].id,
    };
  };
  return { ready };
}

test("device_create with platform ios and no computer, with two ready bridges, answers DEVICE_COMPUTER_REQUIRED naming both", async (t) => {
  const { service, simulators, actions } = fixture(t);
  const { ready } = macs(simulators);
  let made = 0;
  simulators.created = (record) => ({
    bridge: { id: record.bridge.id, identity: `NEW-UDID-${++made}` },
  });
  const create = (input) =>
    actions.run("create", input, { caller, canCreate: () => true });
  const error = await create({ name: "Agent phone", platform: "ios" }).catch((e) => e);
  assert.equal(error.code, "DEVICE_COMPUTER_REQUIRED");
  assert.deepEqual(error.computers, [
    { id: "b-000000000001", name: "Studio" },
    { id: "b-000000000002", name: "Laptop" },
  ]);
  assert.match(
    deviceToolMessage(error),
    /Paired Macs that can: "Studio" \(id b-000000000001\), "Laptop" \(id b-000000000002\)\./,
  );
  // A name that is no paired Mac is refused the same way.
  await assert.rejects(create({ name: "X", platform: "ios", computer: "Nope" }), {
    code: "DEVICE_COMPUTER_REQUIRED",
  });
  // A model or runtime the Mac does not list.
  await assert.rejects(
    create({ name: "X", platform: "ios", computer: "Studio", model: "Nokia 3310" }),
    { code: "DEVICE_INPUT_INVALID", detail: "model" },
  );
  // A computer, model or runtime belong to a simulator.
  await assert.rejects(create({ name: "X", computer: "Studio" }), {
    code: "DEVICE_INPUT_INVALID",
    detail: "platform",
  });
  // By name, model and runtime by their names: created on that Mac, the caller's own.
  const { device } = await create({
    name: "Agent phone",
    platform: "ios",
    computer: "studio",
    model: "iPhone 17",
    runtime: "26.5",
  });
  assert.equal(device.kind, "simulator");
  assert.equal(device.platform, "ios");
  assert.equal(device.own, true);
  assert.equal(device.owned, true);
  assert.equal(service.store.get(device.id).bridge.id, "b-000000000001");
  assert.equal(
    service.store.get(device.id).model,
    "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
  );
  // With one Mac able, it needs no name.
  ready.delete("b-000000000002");
  const second = await create({ name: "Second", platform: "ios" });
  assert.equal(second.device.kind, "simulator");
  ready.clear();
  const none = await create({ name: "Third", platform: "ios" }).catch((e) => e);
  assert.deepEqual(none.computers, []);
  assert.match(deviceToolMessage(none), /No paired Mac can run iOS Simulators right now/);
});

test("devices_list shows a simulator with platform ios and computer", async (t) => {
  const { service, iphone, run } = fixture(t);
  service.sources.simulator.placeName = () => "Studio";
  const listed = (await run("list", {})).devices.find(
    (device) => device.id === iphone.id,
  );
  assert.deepEqual(
    {
      kind: listed.kind,
      platform: listed.platform,
      computer: listed.computer,
      computerId: listed.computerId,
      connected: listed.connected,
      owned: listed.owned,
    },
    {
      kind: "simulator",
      platform: "ios",
      computer: "Studio",
      computerId: "b-000000000001",
      connected: true,
      owned: false,
    },
  );
});

test("two Macs of one name are named by id: the name alone answers DEVICE_COMPUTER_REQUIRED with both ids", async (t) => {
  const { service, simulators, actions } = fixture(t);
  macs(simulators);
  const list = simulators.bridges.list();
  list[1].name = "Studio";
  let made = 0;
  simulators.created = (record) => ({
    bridge: { id: record.bridge.id, identity: `TWIN-UDID-${++made}` },
  });
  const create = (input) =>
    actions.run("create", input, { caller, canCreate: () => true });
  const error = await create({ name: "Twin", platform: "ios", computer: "Studio" }).catch(
    (caught) => caught,
  );
  assert.equal(error.code, "DEVICE_COMPUTER_REQUIRED");
  assert.deepEqual(error.computers, [
    { id: "b-000000000001", name: "Studio" },
    { id: "b-000000000002", name: "Studio" },
  ]);
  assert.match(deviceToolMessage(error), /\(id b-000000000002\)/);
  const { device } = await create({
    name: "Twin",
    platform: "ios",
    computer: "b-000000000002",
  });
  assert.equal(service.store.get(device.id).bridge.id, "b-000000000002");
});
