import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  MAX_RUNTIMES,
  XCODE_APP,
  installedXcodes,
  runtimesOf,
  xcodeBase,
  xcodeStatus,
} from "../../server/features/device-bridges/client/ios/xcode.js";
import { xcodeTools } from "../../server/features/device-bridges/client/ios/simctl.js";
import { DEVELOPER_DIR, fakeXcode, probedRuntimes } from "../helpers/fake-xcode.js";

// Whether a bridge computer can run iOS Simulators (client/ios/xcode.js), against
// scripted answers and against the fake Xcode (tests/fixtures/fake-xcrun.mjs).
const CLT = "/Library/Developer/CommandLineTools";

// A `run` that answers by tool name and first argument, and records the calls.
function scripted(answers) {
  const calls = [];
  const run = async (file, args, options) => {
    calls.push({ file, args, developerDir: options?.env?.DEVELOPER_DIR ?? null });
    const name = file.split("/").pop();
    const key = [name, ...args.filter((arg) => !arg.startsWith("/"))].join(" ");
    const found = Object.entries(answers).find(([prefix]) => key.startsWith(prefix));
    return { code: 0, stdout: "", stderr: "", ...(found?.[1] ?? {}) };
  };
  return { run, calls };
}
const xcode = {
  "xcodebuild -version": { stdout: "Xcode 26.6\nBuild version 17F113\n" },
  "xcrun simctl list -j runtimes": { stdout: JSON.stringify(probedRuntimes()) },
};

test("on linux there is no ios capability", async () => {
  const { run, calls } = scripted(xcode);
  assert.equal(await xcodeStatus({ run, env: {}, platform: "linux" }), null);
  assert.deepEqual(calls, []);
});

test("the Command Line Tools selected with Xcode.app present uses DEVELOPER_DIR and reports Xcode 26.6 17F113", async () => {
  const { run, calls } = scripted({
    ...xcode,
    "xcode-select -p": { stdout: `${CLT}\n` },
  });
  const status = await xcodeStatus({
    run,
    env: { PATH: "/usr/bin" },
    platform: "darwin",
    exists: (file) => file === XCODE_APP,
  });
  assert.deepEqual(status.xcode, {
    version: "26.6",
    build: "17F113",
    developerDir: XCODE_APP,
  });
  assert.equal(status.problem, null);
  assert.equal(status.env.DEVELOPER_DIR, XCODE_APP);
  // Every call after xcode-select runs on that Xcode, and nothing asks for sudo.
  for (const call of calls.slice(1)) assert.equal(call.developerDir, XCODE_APP);
  assert.ok(calls.every((call) => !call.file.includes("sudo")));
  assert.deepEqual(
    calls.map((call) => [call.file.split("/").pop(), ...call.args.slice(0, 2)]),
    [
      ["xcode-select", "-p"],
      ["xcodebuild", "-version"],
      ["xcodebuild", "-license", "check"],
      ["xcodebuild", "-checkFirstLaunchStatus"],
      ["xcrun", "simctl", "list"],
    ],
  );
  // The tools are the system's own, by absolute path.
  assert.ok(calls.every((call) => call.file.startsWith("/usr/bin/")));
});

test("no Xcode.app gives XCODE_MISSING; an unaccepted licence XCODE_LICENSE; no iOS runtime NO_RUNTIME", async () => {
  const clt = scripted({ "xcode-select -p": { stdout: `${CLT}\n` } });
  const missing = await xcodeStatus({
    run: clt.run,
    env: {},
    platform: "darwin",
    exists: () => false,
    xcodes: () => [],
  });
  assert.deepEqual([missing.xcode, missing.problem], [null, "XCODE_MISSING"]);
  assert.equal(clt.calls.length, 1);

  const licence = scripted({ ...xcode, "xcodebuild -license": { code: 1 } });
  const unaccepted = await xcodeStatus({
    run: licence.run,
    env: { DEVELOPER_DIR },
    platform: "darwin",
  });
  assert.equal(unaccepted.problem, "XCODE_LICENSE");
  assert.equal(unaccepted.xcode.build, "17F113");

  const first = scripted({
    ...xcode,
    "xcodebuild -checkFirstLaunchStatus": { code: 69 },
  });
  assert.equal(
    (await xcodeStatus({ run: first.run, env: { DEVELOPER_DIR }, platform: "darwin" }))
      .problem,
    "XCODE_FIRST_LAUNCH",
  );

  const watchOnly = probedRuntimes();
  watchOnly.runtimes = watchOnly.runtimes.filter((runtime) => runtime.platform !== "iOS");
  const none = scripted({
    ...xcode,
    "xcrun simctl list -j runtimes": { stdout: JSON.stringify(watchOnly) },
  });
  const empty = await xcodeStatus({
    run: none.run,
    env: { DEVELOPER_DIR },
    platform: "darwin",
  });
  assert.deepEqual([empty.problem, empty.runtimes], ["NO_RUNTIME", []]);

  const broken = scripted({
    ...xcode,
    "xcrun simctl list -j runtimes": { code: 1, stderr: "CoreSimulatorService died" },
  });
  assert.equal(
    (await xcodeStatus({ run: broken.run, env: { DEVELOPER_DIR }, platform: "darwin" }))
      .problem,
    "SIMCTL_FAILED",
  );
});

test("runtimes and device types are bounded and limited to iPhone and iPad", () => {
  const { runtimes, deviceTypes } = runtimesOf(probedRuntimes());
  // The unavailable iOS 18.6 and watchOS are left out.
  assert.deepEqual(runtimes, [
    {
      id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
      name: "iOS 26.5",
      version: "26.5",
    },
  ]);
  assert.equal(deviceTypes.length, 40);
  assert.deepEqual(deviceTypes[0], {
    id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro",
    name: "iPhone 17 Pro",
    family: "iPhone",
  });
  assert.equal(deviceTypes.filter((type) => type.family === "iPhone").length, 20);
  assert.equal(deviceTypes.filter((type) => type.family === "iPad").length, 20);
  assert.ok(deviceTypes.some((type) => type.name === "iPad Pro 13-inch (M5)"));

  // Many runtimes: the newest 8, newest first.
  const many = { runtimes: [] };
  for (let minor = 0; minor < 12; minor++)
    many.runtimes.push({
      identifier: `com.apple.CoreSimulator.SimRuntime.iOS-18-${minor}`,
      platform: "iOS",
      version: `18.${minor}`,
      name: `iOS 18.${minor}`,
      isAvailable: true,
      supportedDeviceTypes: [],
    });
  const bounded = runtimesOf(many).runtimes;
  assert.equal(bounded.length, MAX_RUNTIMES);
  assert.deepEqual(bounded.map((runtime) => runtime.version).slice(0, 3), [
    "18.11",
    "18.10",
    "18.9",
  ]);
});

test("through the fake Xcode the status reads xcodebuild and simctl of that folder, in its set", async (t) => {
  const fake = fakeXcode(t);
  const env = { ...process.env, ...fake.env };
  assert.equal(xcodeTools(env).plutil, `${fake.bin}/plutil`);
  const status = await xcodeStatus({ env, platform: "darwin" });
  assert.deepEqual(
    [status.xcode.version, status.xcode.build, status.problem],
    ["26.6", "17F113", null],
  );
  assert.equal(status.runtimes.length, 1);
  assert.deepEqual(fake.simctlCalls(), [["list", "-j", "runtimes"]]);
  assert.ok(fake.calls().every((call) => call.developerDir === DEVELOPER_DIR));

  fake.xcode({ ...{ version: "26.6", build: "17F113" }, license: false });
  assert.equal((await xcodeStatus({ env, platform: "darwin" })).problem, "XCODE_LICENSE");
});

// An Xcode.app of `version` in `dir` as Xcode lays out its version.plist.
function fakeApp(dir, name, version) {
  fs.mkdirSync(path.join(dir, name, "Contents", "Developer"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, name, "Contents", "version.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleShortVersionString</key>\n\t<string>${version}</string>\n\t<key>ProductBuildVersion</key>\n\t<string>17F113</string>\n</dict>\n</plist>\n`,
  );
}

test("without /Applications/Xcode.app the newest /Applications/Xcode*.app is used", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "applications-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fakeApp(dir, "Xcode-26.4.app", "26.4");
  fakeApp(dir, "Xcode-beta.app", "26.10");
  fakeApp(dir, "Xcode_26.6.app", "26.6");
  fakeApp(dir, "Xcode-broken.app", "not a version");
  fakeApp(dir, "Simulator.app", "99.0");
  fs.mkdirSync(path.join(dir, "Xcode-empty.app"));
  assert.deepEqual(installedXcodes({ dir }), [
    path.join(dir, "Xcode-beta.app", "Contents", "Developer"),
    path.join(dir, "Xcode_26.6.app", "Contents", "Developer"),
    path.join(dir, "Xcode-26.4.app", "Contents", "Developer"),
  ]);
  assert.deepEqual(installedXcodes({ dir: path.join(dir, "missing") }), []);

  const { run, calls } = scripted({
    ...xcode,
    "xcode-select -p": { stdout: `${CLT}\n` },
  });
  const base = await xcodeBase({
    run,
    env: {},
    platform: "darwin",
    exists: () => false,
    xcodes: () => installedXcodes({ dir }),
  });
  const newest = path.join(dir, "Xcode-beta.app", "Contents", "Developer");
  assert.equal(base.env.DEVELOPER_DIR, newest);
  assert.equal(base.problem, null);
  for (const call of calls.slice(1)) assert.equal(call.developerDir, newest);
  // Xcode.app, when there, wins; an explicit DEVELOPER_DIR wins over both.
  const app = await xcodeBase({
    run,
    env: {},
    platform: "darwin",
    exists: (file) => file === XCODE_APP,
    xcodes: () => assert.fail("not scanned"),
  });
  assert.equal(app.env.DEVELOPER_DIR, XCODE_APP);
  const chosen = await xcodeBase({
    run,
    env: { DEVELOPER_DIR: "/Volumes/X/Xcode.app/Contents/Developer" },
    platform: "darwin",
    xcodes: () => assert.fail("not scanned"),
  });
  assert.equal(chosen.env.DEVELOPER_DIR, "/Volumes/X/Xcode.app/Contents/Developer");
});
