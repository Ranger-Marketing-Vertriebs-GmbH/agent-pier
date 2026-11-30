import test from "node:test";
import assert from "node:assert/strict";
import {
  SimulatorTracker,
  simulatorsOf,
} from "../../server/features/device-bridges/client/ios/simulator-tracker.js";
import { IOS_RUNTIME, probedRuntimes } from "../helpers/fake-xcode.js";
import { manualTimers } from "../helpers/manual-timers.js";

// The simulators a bridge finds (client/ios/simulator-tracker.js), from simctl's
// JSON as Xcode 26.6 prints it, polled on manual timers.
const UDID_A = "273E72B3-F994-4214-8E57-55DDDF660859";
const UDID_B = "EBC15B3C-7870-4715-8690-E13E2ACF7D8C";
const OLD_RUNTIME = "com.apple.CoreSimulator.SimRuntime.iOS-18-6";
const device = (fields) => ({
  dataPath: `/tmp/set/${fields.udid}/data`,
  dataPathSize: 0,
  logPath: `/tmp/set/logs/${fields.udid}`,
  isAvailable: true,
  deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
  state: "Shutdown",
  ...fields,
});

// A simctl whose `list -j` answers what `devices` holds now, with the probed runtimes.
function fakeSimctl(devices) {
  const calls = [];
  return {
    calls,
    devices,
    async json(args) {
      calls.push(args.join(" "));
      if (this.failing)
        throw Object.assign(new Error("x"), { code: "DEVICE_SIMULATOR_FAILED" });
      return { devices: structuredClone(this.devices), ...probedRuntimes() };
    },
  };
}

// The bridge's created list as created.js keeps it.
const createdList = (udids = []) => {
  const set = new Set(udids);
  return {
    has: (udid) => set.has(udid),
    add: (udid) => set.add(udid),
    list: () => [...set],
    remove: (udid) => set.delete(udid),
  };
};

function tracker({ devices, created = createdList(), onList }) {
  const clock = manualTimers();
  const sent = [];
  const simctl = fakeSimctl(devices);
  const logs = [];
  const tracked = new SimulatorTracker({
    simctl,
    created,
    onChange: (list) => sent.push({ at: clock.now(), list }),
    timers: clock.timers,
    now: clock.now,
    log: (line) => logs.push(line),
    ...(onList && { onList }),
  });
  return { clock, sent, simctl, tracked, logs };
}

test("simulators are read from simctl with their runtime and device type names", () => {
  const list = simulatorsOf(
    {
      devices: {
        [IOS_RUNTIME]: [device({ udid: UDID_A, name: "iPhone 17", state: "Booted" })],
        "com.apple.CoreSimulator.SimRuntime.watchOS-26-5": [
          device({ udid: UDID_B, name: "Watch", deviceTypeIdentifier: "x" }),
        ],
      },
    },
    probedRuntimes(),
    new Set([UDID_A]),
  );
  assert.deepEqual(list, [
    {
      udid: UDID_A,
      name: "iPhone 17",
      state: "booted",
      available: true,
      runtime: { id: IOS_RUNTIME, name: "iOS 26.5" },
      deviceType: {
        id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
        name: "iPhone 17",
      },
      created: true,
    },
  ]);
});

test("an unavailable runtime gives available false", () => {
  const list = simulatorsOf(
    {
      devices: {
        [OLD_RUNTIME]: [
          device({
            udid: UDID_A,
            name: "Old phone",
            isAvailable: false,
            availabilityError: "runtime profile not found",
          }),
        ],
        "com.apple.CoreSimulator.SimRuntime.iOS-17-0": [
          device({ udid: UDID_B, name: "Gone runtime" }),
        ],
      },
    },
    probedRuntimes(),
    new Set(),
  );
  assert.deepEqual(
    list.map((entry) => [entry.name, entry.available, entry.runtime.name]),
    [
      ["Old phone", false, "iOS 18.6"],
      // A runtime simctl no longer lists is named from its identifier.
      ["Gone runtime", false, "iOS 17.0"],
    ],
  );
});

test("a malformed entry is dropped and the rest kept", () => {
  const list = simulatorsOf(
    {
      devices: {
        [IOS_RUNTIME]: [
          null,
          { udid: "not-a-udid", name: "x", state: "Booted" },
          device({ udid: UDID_B, name: 42 }),
          device({ udid: UDID_A, name: "Kept", state: "Shutting Down" }),
          device({ udid: UDID_A, name: "Twice" }),
          device({
            udid: "11111111-2222-3333-4444-555555555555",
            name: "Odd",
            state: "Creating",
          }),
        ],
      },
    },
    probedRuntimes(),
    new Set(),
  );
  assert.deepEqual(
    list.map((entry) => [entry.name, entry.state]),
    [["Kept", "shutting-down"]],
  );
});

test("a simulator booted outside the bridge shows booted at the next poll", async () => {
  const { clock, sent, simctl, tracked } = tracker({
    devices: { [IOS_RUNTIME]: [device({ udid: UDID_A, name: "Mine" })] },
  });
  tracked.start();
  await clock.advance(0);
  assert.deepEqual(
    sent.map((entry) => entry.list.map((sim) => sim.state)),
    [["shutdown"]],
  );
  // The owner boots it in Simulator.app.
  simctl.devices[IOS_RUNTIME][0].state = "Booted";
  await clock.advance(4999);
  assert.equal(sent.length, 1);
  await clock.advance(1);
  assert.deepEqual(sent.at(-1).list[0].state, "booted");
  assert.equal(tracked.get(UDID_A).state, "booted");
  // Nothing changed: nothing is sent.
  await clock.advance(5000);
  assert.equal(sent.length, 2);
  tracked.stop();
  assert.equal(clock.pending(), 0);
});

test("a refresh after an own operation sends at once, also a quick change back", async () => {
  const { clock, sent, simctl, tracked } = tracker({
    devices: { [IOS_RUNTIME]: [device({ udid: UDID_A, name: "Mine" })] },
  });
  tracked.start();
  await clock.advance(1000);
  assert.equal(sent.length, 1);
  simctl.devices[IOS_RUNTIME][0].state = "Booted";
  const list = await tracked.refresh();
  assert.equal(list[0].state, "booted");
  await clock.settle();
  assert.deepEqual([sent.length, sent.at(-1).at], [2, 1000]);
  // A second change right after goes at once too: AgentPier heard of the first
  // (the boot's answer follows it), so the change back must reach it as well.
  simctl.devices[IOS_RUNTIME][0].state = "Shutdown";
  await tracked.refresh();
  await clock.settle();
  assert.deepEqual(
    [sent.length, sent.at(-1).at, sent.at(-1).list[0].state],
    [3, 1000, "shutdown"],
  );
  tracked.stop();
});

test("a failing poll keeps the last list and is logged once", async () => {
  const { clock, sent, simctl, tracked, logs } = tracker({
    devices: { [IOS_RUNTIME]: [device({ udid: UDID_A, name: "Mine" })] },
  });
  tracked.start();
  await clock.advance(0);
  simctl.failing = true;
  await clock.advance(15_000);
  assert.equal(tracked.list().length, 1);
  assert.equal(sent.length, 1);
  assert.equal(logs.length, 1);
  simctl.failing = false;
  simctl.devices[IOS_RUNTIME][0].state = "Booted";
  await clock.advance(5000);
  assert.equal(sent.at(-1).list[0].state, "booted");
  tracked.stop();
});

test("the created flag follows the bridge's own list", async () => {
  const created = createdList();
  const { clock, sent, tracked } = tracker({
    devices: { [IOS_RUNTIME]: [device({ udid: UDID_A, name: "Mine" })] },
    created,
  });
  tracked.start();
  await clock.advance(0);
  assert.equal(sent.at(-1).list[0].created, false);
  created.add(UDID_A);
  await tracked.refresh();
  await clock.advance(500);
  assert.equal(sent.at(-1).list[0].created, true);
  tracked.stop();
});

test("one simctl list -j per poll, which the bridge also reads its runtimes from", async () => {
  const answers = [];
  const { clock, simctl, tracked } = tracker({
    devices: { [IOS_RUNTIME]: [device({ udid: UDID_A, name: "Mine" })] },
    onList: (answer) => answers.push(answer),
  });
  tracked.start();
  await clock.advance(5000);
  assert.deepEqual(simctl.calls, ["list -j", "list -j"]);
  assert.equal(answers.length, 2);
  assert.ok(Array.isArray(answers[0].runtimes));
  tracked.stop();
});

test("a created simulator that no longer exists leaves the created list", async () => {
  const created = createdList([UDID_A, UDID_B]);
  const { clock, simctl, tracked } = tracker({
    devices: {
      [IOS_RUNTIME]: [device({ udid: UDID_A, name: "Mine" })],
      // Not an iOS runtime: still a simulator that exists.
      "com.apple.CoreSimulator.SimRuntime.watchOS-26-5": [],
    },
    created,
  });
  tracked.start();
  await clock.advance(0);
  // One answer without it may be an odd one: the second takes it out.
  assert.deepEqual(created.list(), [UDID_A, UDID_B]);
  await clock.advance(5000);
  assert.deepEqual(created.list(), [UDID_A]);
  // A failed poll prunes nothing.
  simctl.failing = true;
  simctl.devices[IOS_RUNTIME] = [];
  await clock.advance(15_000);
  assert.deepEqual(created.list(), [UDID_A]);
  tracked.stop();
});
