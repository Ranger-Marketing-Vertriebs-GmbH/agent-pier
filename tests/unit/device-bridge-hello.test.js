import test from "node:test";
import assert from "node:assert/strict";
import {
  capabilitiesUpdate,
  helloSummary,
} from "../../server/features/device-bridges/bridge-hello.js";

// What AgentPier keeps of a bridge's hello (bridge-hello.js), the iOS capability
// in particular.
const ios = {
  xcode: { version: "26.6", build: "17F113" },
  runtimes: [
    {
      id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
      name: "iOS 26.5",
      version: "26.5",
    },
  ],
  deviceTypes: [
    {
      id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
      name: "iPhone 17",
      family: "iPhone",
    },
    {
      id: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-12GB",
      name: "iPad Pro 13-inch (M5)",
      family: "iPad",
    },
  ],
  wda: { version: "16.15.3", state: "absent", problem: null },
  apps: true,
  problem: null,
};
const hello = (capabilities, os = "darwin") => ({
  t: "hello",
  protocol: 1,
  os,
  capabilities,
});

test("helloSummary keeps a valid ios-simulator capability and drops what is over a bound", () => {
  assert.deepEqual(helloSummary(hello({ "ios-simulator": ios })).capabilities, {
    android: null,
    "ios-simulator": ios,
    "ios-device": null,
  });
  const runtime = (n) => ({
    id: `com.apple.CoreSimulator.SimRuntime.iOS-18-${n}`,
    name: `iOS 18.${n}`,
    version: `18.${n}`,
  });
  const type = (n) => ({
    id: `com.apple.CoreSimulator.SimDeviceType.iPhone-${n}`,
    name: `iPhone ${n}`,
    family: "iPhone",
  });
  const big = helloSummary(
    hello({
      "ios-simulator": {
        ...ios,
        runtimes: Array.from({ length: 50 }, (_, n) => runtime(n)),
        deviceTypes: Array.from({ length: 500 }, (_, n) => type(n)),
      },
    }),
  ).capabilities["ios-simulator"];
  assert.equal(big.runtimes.length, 8);
  assert.equal(big.deviceTypes.length, 40);
  assert.deepEqual(big.runtimes[0], runtime(0));
});

test("helloSummary drops malformed iOS entries, other families and unknown problem codes", () => {
  const summary = helloSummary(
    hello({
      "ios-simulator": {
        xcode: { version: "26.6; rm -rf", build: "17F113" },
        runtimes: [
          { id: "com.apple.CoreSimulator.SimRuntime.watchOS-26-5", version: "26.5" },
          { id: "../../etc", version: "1.0" },
          {
            id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
            version: "26.5",
            name: "x".repeat(500),
          },
          "nonsense",
        ],
        deviceTypes: [
          {
            id: "com.apple.CoreSimulator.SimDeviceType.Apple-Watch-Series-11-46mm",
            name: "Watch",
            family: "Apple Watch",
          },
          ...ios.deviceTypes,
        ],
        wda: { version: 7, state: "building", problem: "WDA_BUILD_FAILED" },
        apps: "yes",
        problem: "SOMETHING_NEW",
      },
    }),
  ).capabilities["ios-simulator"];
  assert.equal(summary.xcode, null);
  assert.deepEqual(
    summary.runtimes.map((entry) => [entry.id, entry.name.length]),
    [["com.apple.CoreSimulator.SimRuntime.iOS-26-5", 60]],
  );
  assert.deepEqual(summary.deviceTypes, ios.deviceTypes);
  assert.deepEqual(summary.wda, { version: null, state: "absent", problem: null });
  assert.equal(summary.apps, false);
  assert.equal(summary.problem, null);
  // A problem AgentPier knows is kept.
  assert.equal(
    helloSummary(hello({ "ios-simulator": { problem: "XCODE_LICENSE" } })).capabilities[
      "ios-simulator"
    ].problem,
    "XCODE_LICENSE",
  );
  // So is a WebDriverAgent problem, and only as WebDriverAgent's.
  const wda = helloSummary(
    hello({
      "ios-simulator": {
        wda: { version: "16.15.3", state: "failed", problem: "WDA_DOWNLOAD_FAILED" },
        problem: "WDA_DOWNLOAD_FAILED",
      },
    }),
  ).capabilities["ios-simulator"];
  assert.deepEqual(wda.wda, {
    version: "16.15.3",
    state: "failed",
    problem: "WDA_DOWNLOAD_FAILED",
  });
  assert.equal(wda.problem, null);
});

test("a bridge without iOS (Linux, or an older client) reports a null ios-simulator", () => {
  const android = { adb: { version: "1.0.41", origin: "system" }, problem: null };
  assert.deepEqual(helloSummary(hello({ android })).capabilities, {
    android,
    "ios-simulator": null,
    "ios-device": null,
  });
});

test("a capabilities message changes only the keys it names", () => {
  const android = { adb: { version: "1.0.41", origin: "system" }, problem: null };
  const before = helloSummary(hello({ android, "ios-simulator": ios })).capabilities;
  const after = capabilitiesUpdate(
    before,
    { "ios-simulator": { ...ios, wda: { version: "16.15.3", state: "ready" } } },
    { os: "darwin" },
  );
  assert.deepEqual(after.android, android);
  assert.equal(after["ios-simulator"].wda.state, "ready");
  const androidOnly = capabilitiesUpdate(
    after,
    { android: { adb: null, problem: "ADB_DOWNLOADING" } },
    { os: "darwin" },
  );
  assert.equal(androidOnly["ios-simulator"].wda.state, "ready");
  assert.equal(androidOnly.android.problem, "ADB_DOWNLOADING");
});

test("an ios-simulator capability is kept only from a Mac", () => {
  assert.equal(
    helloSummary(hello({ "ios-simulator": ios }, "linux")).capabilities["ios-simulator"],
    null,
  );
  // A capabilities message later is read against the hello's system.
  const linux = helloSummary(hello({}, "linux"));
  assert.equal(
    capabilitiesUpdate(linux.capabilities, { "ios-simulator": ios }, { os: "linux" })[
      "ios-simulator"
    ],
    null,
  );
});

// The iPhones' side of a Mac (client/ios/iphones.js).
const iosDevice = {
  xcode: { version: "26.6", build: "17F113" },
  devicectl: "518.33",
  teams: [{ id: "ABCDE12345", name: "Test Person" }],
  team: { id: "ABCDE12345", name: "Test Person" },
  wda: { version: "16.15.3", state: "absent", problem: null },
  problem: null,
};

test("helloSummary keeps a valid ios-device capability, from a Mac only", () => {
  assert.deepEqual(
    helloSummary(hello({ "ios-device": iosDevice })).capabilities["ios-device"],
    iosDevice,
  );
  assert.equal(
    helloSummary(hello({ "ios-device": iosDevice }, "linux")).capabilities["ios-device"],
    null,
  );
  // A team Xcode does not list has no name.
  assert.deepEqual(
    helloSummary(
      hello({
        "ios-device": {
          ...iosDevice,
          team: { id: "ZZZZZ99999" },
          problem: "TEAM_UNKNOWN",
        },
      }),
    ).capabilities["ios-device"].team,
    { id: "ZZZZZ99999", name: null },
  );
});

test("helloSummary bounds an oversized team list and drops malformed ios-device values", () => {
  const teams = Array.from({ length: 30 }, (_, index) => ({
    id: `TEAM${String(index).padStart(6, "0")}`,
    name: "n".repeat(500),
  }));
  const summary = helloSummary(
    hello({
      "ios-device": {
        xcode: { version: "x", build: "17F113" },
        devicectl: "518.33; rm -rf /",
        teams: [{ id: "lowercase1", name: "x" }, "nonsense", ...teams],
        team: { id: "not a team" },
        wda: { version: 7, state: "melting", problem: "WDA_FAILED" },
        problem: "SOMETHING_NEW",
      },
    }),
  ).capabilities["ios-device"];
  assert.equal(summary.teams.length, 10);
  assert.ok(summary.teams.every((entry) => /^TEAM\d{6}$/.test(entry.id)));
  assert.ok(summary.teams.every((entry) => entry.name.length === 60));
  assert.equal(summary.xcode, null);
  assert.equal(summary.devicectl, null);
  assert.equal(summary.team, null);
  // The simulators' WDA problem is not one of the iPhones' driver.
  assert.deepEqual(summary.wda, { version: null, state: "absent", problem: null });
  assert.equal(summary.problem, null);
  for (const problem of ["TEAM_FREE", "XCODE_NO_ACCOUNT", "DEVICECTL_FAILED"])
    assert.equal(
      helloSummary(hello({ "ios-device": { problem } })).capabilities["ios-device"]
        .problem,
      problem,
    );
  assert.equal(
    helloSummary(
      hello({
        "ios-device": {
          wda: { version: "16.15.3", state: "building", problem: "WDA_KEYCHAIN_LOCKED" },
        },
      }),
    ).capabilities["ios-device"].wda.problem,
    "WDA_KEYCHAIN_LOCKED",
  );
});

test("a capabilities message with ios-device leaves ios-simulator as it was", () => {
  const before = helloSummary(hello({ "ios-simulator": ios })).capabilities;
  const after = capabilitiesUpdate(
    before,
    { "ios-device": { ...iosDevice, problem: "TEAM_NOT_SET", team: null } },
    { os: "darwin" },
  );
  assert.deepEqual(after["ios-simulator"], ios);
  assert.equal(after["ios-device"].problem, "TEAM_NOT_SET");
});

test("helloSummary keeps the iPhones' UI driver states and problems", () => {
  for (const problem of [
    "WDA_SIGNING_FAILED",
    "WDA_KEYCHAIN_LOCKED",
    "WDA_BUILD_FAILED",
    "XCODE_NO_ACCOUNT",
  ])
    assert.equal(
      helloSummary(
        hello({
          "ios-device": {
            ...iosDevice,
            wda: { ...iosDevice.wda, state: "failed", problem },
          },
        }),
      ).capabilities["ios-device"].wda.problem,
      problem,
    );
  assert.equal(
    helloSummary(
      hello({
        "ios-device": { ...iosDevice, wda: { ...iosDevice.wda, state: "building" } },
      }),
    ).capabilities["ios-device"].wda.state,
    "building",
  );
  // A chosen team Xcode does not list (yet) has no name: null, never "".
  assert.deepEqual(
    helloSummary(
      hello({ "ios-device": { ...iosDevice, team: { id: "ABCDE12345", name: null } } }),
    ).capabilities["ios-device"].team,
    { id: "ABCDE12345", name: null },
  );
});
