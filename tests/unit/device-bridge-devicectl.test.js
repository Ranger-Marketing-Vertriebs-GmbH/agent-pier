import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  devicectl,
  devicectlFailure,
  isIphoneUdid,
} from "../../server/features/device-bridges/client/ios/devicectl.js";
import { UDID } from "../../server/features/device-bridges/client/ios/simulator-tracker.js";
import { IPHONE_UDID, fakeXcode } from "../helpers/fake-xcode.js";

// devicectl as the bridge runs it for iPhones (client/ios/devicectl.js), against the
// fake devicectl (tests/fixtures/fake-devicectl.mjs) that answers with the captured
// JSON of a real iPhone (tests/fixtures/ios/devicectl-*.json).
const fixture = (name) =>
  JSON.parse(
    fs.readFileSync(new URL(`../fixtures/ios/devicectl-${name}.json`, import.meta.url)),
  );

function setUp(t, options = {}) {
  const fake = fakeXcode(t, options);
  const runDir = path.join(fake.dir, "run");
  const env = {
    ...fake.env,
    PATH: process.env.PATH,
    DEVICECTL_CHILD_SECRET: "never on the phone",
    DEVICECTL_CHILD_DYLD_INSERT_LIBRARIES: "/tmp/x.dylib",
  };
  const logs = [];
  return {
    fake,
    runDir,
    logs,
    ctl: devicectl({ env, runDir, log: (line) => logs.push(line) }),
  };
}

test("devicectl writes its JSON to the run folder, removes it, and passes no DEVICECTL_CHILD_ variable", async (t) => {
  const { fake, runDir, ctl } = setUp(t, { iphones: [{ udid: IPHONE_UDID }] });
  const result = await ctl.json(["list", "devices"], { timeoutS: 12 });
  assert.equal(result.devices.length, 1);
  assert.equal(result.devices[0].hardwareProperties.udid, IPHONE_UDID);
  assert.equal(ctl.version(), "518.33");
  // Nothing is left in the run folder.
  assert.deepEqual(fs.readdirSync(runDir), []);
  const [call] = fake.calls().filter((entry) => entry.argv[0] === "devicectl");
  assert.deepEqual(call.childEnv, []);
  const file = call.argv.at(-1);
  assert.equal(path.dirname(file), runDir);
  assert.deepEqual(call.argv.slice(0, -1), [
    "devicectl",
    "list",
    "devices",
    "--quiet",
    "--timeout",
    "12",
    "--json-output",
  ]);
  assert.equal(ctl.env.DEVICECTL_CHILD_SECRET, undefined);
  assert.equal(ctl.env.AGENTPIER_DEVICE_BRIDGE_XCRUN, fake.xcrun);
});

test("a not-found device maps to DEVICE_IPHONE_DISCONNECTED", async (t) => {
  const { runDir, ctl } = setUp(t);
  await assert.rejects(
    ctl.json(["device", "info", "lockState", "-d", IPHONE_UDID]),
    (error) =>
      error.code === "DEVICE_IPHONE_DISCONNECTED" &&
      error.devicectlCode === 1000 &&
      error.domain === "com.apple.dt.CoreDeviceError",
  );
  assert.deepEqual(fs.readdirSync(runDir), []);
  // The captured answer itself.
  assert.equal(
    devicectlFailure(fixture("err-unknown-device").error).code,
    "DEVICE_IPHONE_DISCONNECTED",
  );
});

test("the locked fixture maps to DEVICE_LOCKED, the unlocked one passes", async (t) => {
  assert.equal(fixture("lockstate").result.passcodeRequired, true);
  assert.equal(fixture("lockstate-unlocked").result.passcodeRequired, false);
  const { fake, ctl } = setUp(t, { iphones: [{ udid: IPHONE_UDID, locked: true }] });
  await assert.rejects(ctl.checkUnlocked(IPHONE_UDID), { code: "DEVICE_LOCKED" });
  fake.iphone({ udid: IPHONE_UDID, locked: false });
  await ctl.checkUnlocked(IPHONE_UDID);
});

test("any other failure is DEVICE_IPHONE_FAILED with its domain and code; the description stays in the bridge log", async (t) => {
  const { fake, ctl, logs } = setUp(t, { iphones: [{ udid: IPHONE_UDID }] });
  const description =
    "Could not open /Users/owner/Library/x for Owner's iPhone.\nSecond line\u0007";
  fake.behave({
    devicectl: {
      fail: {
        "device info details": { domain: "CoreDevice.ActionError", code: 3, description },
      },
    },
  });
  await assert.rejects(
    ctl.json(["device", "info", "details", "-d", IPHONE_UDID]),
    (error) =>
      error.code === "DEVICE_IPHONE_FAILED" &&
      error.detail === "CoreDevice.ActionError 3" &&
      error.devicectlCode === 3 &&
      !error.message.includes("/Users/") &&
      !error.message.includes("Owner"),
  );
  // The bridge's own log keeps the first line, without control characters.
  assert.equal(logs.length, 1);
  assert.match(logs[0], /Could not open \/Users\/owner\/Library\/x for Owner's iPhone\./);
  assert.ok(!logs[0].includes("Second line"));
  // An odd domain is no detail of its own.
  const odd = devicectlFailure({ code: 7, domain: "x y/../z", userInfo: {} });
  assert.equal(odd.detail, "devicectl 7");
  assert.equal(devicectlFailure(null).detail, "devicectl");
});

test("a devicectl that writes no answer is DEVICE_IPHONE_FAILED", async (t) => {
  const runDir = fs.mkdtempSync(path.join(fakeXcode(t).dir, "run-"));
  const ctl = devicectl({
    env: { AGENTPIER_DEVICE_BRIDGE_XCRUN: "/nonexistent/xcrun" },
    runDir,
    run: async () => ({ code: 70, stdout: "", stderr: "crashed" }),
  });
  await assert.rejects(ctl.json(["list", "devices"]), {
    code: "DEVICE_IPHONE_FAILED",
    detail: "devicectl ended with 70",
  });
});

test("an iPhone UDID never has a simulator's shape and the other way round", () => {
  for (const udid of [IPHONE_UDID, "00008150-001234560A38801C", "a".repeat(40)]) {
    assert.ok(isIphoneUdid(udid), udid);
    assert.ok(!UDID.test(udid), udid);
  }
  for (const udid of [
    "273E72B3-F994-4214-8E57-55DDDF660859",
    "00008110-000000000000000",
    "00008110-0000000000000001 ",
    "00008110_0000000000000001",
    "g".repeat(40),
    "",
    null,
  ])
    assert.ok(!isIphoneUdid(udid), String(udid));
});
