import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  IphoneTracker,
  MAX_IPHONES,
  iphoneOf,
  iphonesOf,
} from "../../server/features/device-bridges/client/ios/iphone-tracker.js";
import { manualTimers } from "../helpers/manual-timers.js";

// The iPhones a bridge finds (client/ios/iphone-tracker.js), from the captured
// `devicectl list devices` answer of an iPhone 17 Pro Max on iOS 27.2.1, polled on
// manual timers.
const UDID = "00008110-0000000000000001";
const OTHER = "00008150-001234560A38801C";
const captured = () =>
  JSON.parse(
    fs.readFileSync(
      new URL("../fixtures/ios/devicectl-list-devices.json", import.meta.url),
    ),
  ).result.devices[0];

// The captured device with changes: `udid`, and fields of its property groups.
function device({ udid = UDID, hardware = {}, properties = {}, connection = {} } = {}) {
  const value = captured();
  Object.assign(value.hardwareProperties, { udid, ...hardware });
  Object.assign(value.deviceProperties, properties);
  Object.assign(value.connectionProperties, connection);
  for (const group of [
    value.hardwareProperties,
    value.deviceProperties,
    value.connectionProperties,
  ])
    for (const [key, field] of Object.entries(group))
      if (field === undefined) delete group[key];
  return value;
}
const unplugged = { transportType: undefined, tunnelState: "disconnected" };

test("the captured iPhone is ready, with typed fields only", () => {
  const entry = iphoneOf(captured());
  assert.deepEqual(entry, {
    udid: UDID,
    name: "Test iPhone",
    model: "iPhone 17 Pro Max",
    os: "27.2.1",
    transport: "usb",
    state: "ready",
  });
  // Never the serial number, the ECID or the CoreDevice identifier.
  const text = JSON.stringify(entry);
  for (const secret of ["SERIAL0000", "11111111-2222", "Test-iPhone.local", "fd00"])
    assert.ok(!text.includes(secret), secret);
});

test("an untrusted phone is unpaired, Developer Mode off is developer-mode-off, iOS 16 is os-too-old", () => {
  const state = (changes) => iphoneOf(device(changes)).state;
  assert.equal(state({ connection: { pairingState: "unpaired" } }), "unpaired");
  assert.equal(
    state({ properties: { developerModeStatus: "disabled" } }),
    "developer-mode-off",
  );
  assert.equal(state({ properties: { osVersionNumber: "16.7.10" } }), "os-too-old");
  assert.equal(state({ properties: { ddiServicesAvailable: false } }), "preparing");
  // A tunnel that is not up yet alone is no step for the owner: devicectl brings it
  // up when it targets the phone (the tracker does that once, below).
  assert.equal(state({ connection: { tunnelState: "disconnected" } }), "ready");
  assert.equal(state({ connection: unplugged }), "disconnected");
  assert.equal(iphoneOf(device({ connection: unplugged })).transport, null);
  assert.equal(
    iphoneOf(device({ connection: { transportType: "localNetwork" } })).transport,
    "network",
  );
});

test("simulators, Macs, watches and malformed entries are no iPhones; the list is bounded", () => {
  assert.equal(iphoneOf(device({ hardware: { reality: "virtual" } })), null);
  assert.equal(iphoneOf(device({ hardware: { platform: "watchOS" } })), null);
  assert.equal(iphoneOf(device({ hardware: { deviceType: "appleWatch" } })), null);
  assert.equal(iphoneOf(device({ udid: "273E72B3-F994-4214-8E57-55DDDF660859" })), null);
  assert.equal(iphoneOf(null), null);
  assert.equal(iphoneOf({ hardwareProperties: "x" }), null);
  // An iPad takes the same path.
  assert.equal(iphoneOf(device({ hardware: { deviceType: "iPad" } })).state, "ready");
  const many = Array.from({ length: 40 }, (_, index) =>
    device({ udid: `00008110-${String(index).padStart(16, "0")}` }),
  );
  const { list } = iphonesOf({ devices: [device(), device(), ...many] });
  assert.equal(list.length, MAX_IPHONES);
  assert.equal(new Set(list.map((entry) => entry.udid)).size, MAX_IPHONES);
  assert.deepEqual(iphonesOf({}).list, []);
});

test("connected phones are kept before the bound cuts disconnected ones", () => {
  const old = Array.from({ length: 17 }, (_, index) =>
    device({
      udid: `00008110-${String(index + 100).padStart(16, "0")}`,
      connection: unplugged,
    }),
  );
  const { list } = iphonesOf({ devices: [...old, device({ udid: OTHER })] });
  assert.equal(list.length, MAX_IPHONES);
  assert.equal(list[0].udid, OTHER);
  assert.equal(list[0].state, "ready");
  assert.equal(list.filter((entry) => entry.state === "disconnected").length, 15);
});

// A devicectl whose `list devices` answers what `devices` holds now.
function fakeDevicectl(devices) {
  const calls = [];
  return {
    calls,
    devices,
    failing: false,
    async json(args) {
      calls.push(args.join(" "));
      if (args[0] === "list") {
        if (this.failing)
          throw Object.assign(new Error("x"), { code: "DEVICE_IPHONE_FAILED" });
        return { devices: this.devices.map((entry) => structuredClone(entry)) };
      }
      if (args.slice(0, 3).join(" ") === "device info ddiServices") {
        // Targeting the phone brings its tunnel up and mounts the disk image.
        const udid = args[4];
        for (const entry of this.devices)
          if (entry.hardwareProperties.udid === udid) {
            entry.deviceProperties.ddiServicesAvailable = true;
            entry.connectionProperties.tunnelState = "connected";
          }
        return {};
      }
      throw new Error(`unexpected ${args.join(" ")}`);
    },
  };
}

function tracker(devices) {
  const clock = manualTimers();
  const sent = [];
  const reads = [];
  const logs = [];
  const devicectl = fakeDevicectl(devices);
  const tracked = new IphoneTracker({
    devicectl,
    onChange: (list) => sent.push({ at: clock.now(), list }),
    onRead: (ok) => reads.push(ok),
    timers: clock.timers,
    now: clock.now,
    log: (line) => logs.push(line),
  });
  return { clock, sent, reads, logs, devicectl, tracked };
}

test("a phone plugged in shows ready within one poll; unplugged shows disconnected", async () => {
  const { clock, sent, devicectl, tracked } = tracker([]);
  assert.deepEqual(await tracked.start(), []);
  // An empty first list is the same as none sent.
  devicectl.devices = [device()];
  await clock.advance(10_000);
  assert.equal(sent.at(-1).list[0].state, "ready");
  assert.equal(tracked.get(UDID).state, "ready");
  devicectl.devices = [device({ connection: unplugged })];
  await clock.advance(10_000);
  assert.equal(sent.at(-1).list[0].state, "disconnected");
  assert.deepEqual(devicectl.calls.filter((call) => call === "list devices").length, 3);
  tracked.stop();
  await clock.advance(60_000);
  assert.equal(devicectl.calls.length, 3);
  assert.equal(clock.pending(), 0);
});

test("preparing mounts the DDI once and then becomes ready", async () => {
  const { clock, sent, devicectl, tracked } = tracker([
    device({ properties: { ddiServicesAvailable: false } }),
  ]);
  await tracked.start();
  await clock.advance(0);
  assert.equal(tracked.get(UDID).state, "ready");
  assert.deepEqual(
    sent.map((entry) => entry.list[0].state),
    ["preparing", "ready"],
  );
  const mounts = () =>
    devicectl.calls.filter((call) => call.startsWith("device info ddiServices"));
  assert.deepEqual(mounts(), [`device info ddiServices -d ${UDID}`]);
  // Still without it (a mount that did not take): not asked again on this connection.
  devicectl.devices = [device({ properties: { ddiServicesAvailable: false } })];
  const original = devicectl.json;
  devicectl.json = async (args) => {
    if (args[0] !== "device") return original.call(devicectl, args);
    devicectl.calls.push(args.join(" "));
    return {};
  };
  await clock.advance(30_000);
  assert.equal(mounts().length, 1);
  // Still preparing a minute later: asked again, so it never stays there for good.
  await clock.advance(40_000);
  assert.equal(mounts().length, 2);
  tracked.stop();
});

test("a network phone without its tunnel gets it brought up once and becomes ready", async () => {
  const { clock, sent, devicectl, tracked } = tracker([
    device({
      connection: { transportType: "localNetwork", tunnelState: "disconnected" },
      properties: { ddiServicesAvailable: false },
    }),
  ]);
  await tracked.start();
  await clock.advance(0);
  assert.deepEqual(tracked.get(UDID), {
    ...tracked.get(UDID),
    transport: "network",
    state: "ready",
  });
  assert.equal(sent.at(-1).list[0].state, "ready");
  const wakes = () =>
    devicectl.calls.filter((call) => call.startsWith("device info ddiServices"));
  assert.equal(wakes().length, 1);
  // A tunnel that drops again with the disk image there: ready, woken once more
  // only after a minute.
  devicectl.devices[0].connectionProperties.tunnelState = "disconnected";
  await clock.advance(10_000);
  assert.equal(tracked.get(UDID).state, "ready");
  assert.equal(wakes().length, 1);
  await clock.advance(60_000);
  assert.equal(wakes().length, 2);
  tracked.stop();
});

test("a phone plugged in again gets its disk image asked for again", async () => {
  const { clock, devicectl, tracked } = tracker([
    device({ properties: { ddiServicesAvailable: false } }),
  ]);
  await tracked.start();
  await clock.advance(0);
  devicectl.devices = [device({ connection: unplugged })];
  await clock.advance(10_000);
  devicectl.devices = [device({ properties: { ddiServicesAvailable: false } })];
  await clock.advance(10_000);
  await clock.advance(0);
  assert.equal(
    devicectl.calls.filter((call) => call.startsWith("device info ddiServices")).length,
    2,
  );
  tracked.stop();
});

test("a failing devicectl keeps the last list, logs once and tells each read", async () => {
  const { clock, reads, logs, devicectl, tracked } = tracker([device()]);
  await tracked.start();
  devicectl.failing = true;
  await clock.advance(10_000);
  // One failed read after a good one is no failing devicectl yet.
  assert.equal(tracked.failing, false);
  await clock.advance(10_000);
  assert.equal(tracked.failing, true);
  assert.equal(tracked.list().length, 1);
  assert.deepEqual(reads, [true, false, false]);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /DEVICE_IPHONE_FAILED/);
  devicectl.failing = false;
  await tracked.refresh();
  assert.equal(tracked.failing, false);
  tracked.stop();
});

test("a change a refresh finds is sent at once; an unchanged list is not sent again", async () => {
  const { clock, sent, devicectl, tracked } = tracker([device()]);
  await tracked.start();
  assert.equal(sent.length, 1);
  devicectl.devices = [device(), device({ udid: OTHER })];
  await tracked.refresh();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].at, 0);
  assert.equal(sent[1].list.length, 2);
  await clock.advance(30_000);
  assert.equal(sent.length, 2);
  tracked.stop();
});

test("a devicectl that fails before its first good read is failing at once", async () => {
  const { devicectl, tracked } = tracker([device()]);
  devicectl.failing = true;
  await tracked.start();
  assert.equal(tracked.failing, true);
  devicectl.failing = false;
  await tracked.refresh();
  assert.equal(tracked.failing, false);
  tracked.stop();
});
