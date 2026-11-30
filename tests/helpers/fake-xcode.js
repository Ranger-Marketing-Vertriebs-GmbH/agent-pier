import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { iosManifest } from "../../server/features/devices/ios-manifest.js";
import { markedProcesses } from "../../scripts/test-process-sweep.mjs";
import { launcher, zip } from "./fake-android-sdk.js";

/*
 * A fake Xcode for the device bridge's iOS side: a folder with launchers named
 * `xcrun`, `xcodebuild`, `xcode-select`, `plutil`, `defaults` and `sips` for
 * tests/fixtures/fake-xcrun.mjs, its state folder, and a simulator set folder of
 * its own. `env` points the client at them (AGENTPIER_DEVICE_BRIDGE_XCRUN, the set
 * through AGENTPIER_DEVICE_BRIDGE_SIM_SET, DEVELOPER_DIR so xcode-select is not
 * asked, and AGENTPIER_DEVICE_BRIDGE_DIAGNOSTICS for crash reports). No real
 * simulator, Xcode or `~/Library` is touched.
 *
 * - `xcode` is xcode.json (`null`: only the Command Line Tools).
 * - `simulators: [{ name, type?, runtime?, state?, available?, udid? }]` are made
 *   in the set as found simulators (the owner's own).
 * - `device(udid)`, `devices()`, `setState(udid, state)`, `addApp(udid, app)`,
 *   `apps(udid)`, `behave(value)` and `calls()` read and change the fake's state.
 * - `iphones: [{ udid, name?, os?, transport?, paired?, developerMode?, ddi?,
 *   locked? }]` are the real iPhones `xcrun devicectl` lists (fake-devicectl.mjs);
 *   `iphone(entry)` adds or changes one, `unplug(udid)` takes its cable out and
 *   `iphones()` reads them; `phone(udid)` reads one, `iphoneApp(udid, app)`
 *   installs an app on it, `crash(udid, report)` adds a crash report and
 *   `container(udid, bundleId)` is an app's data container folder.
 * - `teams: [{ id, name, free? }]` are the Apple teams of Xcode's accounts
 *   (`defaults read com.apple.dt.Xcode IDEProvisioningTeamByIdentifier`, teams.js);
 *   `setTeams(list)` changes them (null: no account).
 */
const fixtures = fileURLToPath(new URL("../fixtures/", import.meta.url));
export const IOS_RUNTIME = "com.apple.CoreSimulator.SimRuntime.iOS-26-5";
export const IPHONE_17 = "com.apple.CoreSimulator.SimDeviceType.iPhone-17";
export const XCODE = { version: "26.6", build: "17F113" };
export const DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer";
// The scrubbed iPhone of the captured devicectl answers (tests/fixtures/ios/).
export const IPHONE_UDID = "00008110-0000000000000001";
export const TEAM = { id: "ABCDE12345", name: "Test Person" };

/** The PNG the fake screen of `udid` shows (fake-xcrun.mjs). */
export const fakePng = (udid) =>
  Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(`fake ${udid}`)]);

/** The JPEG the fake screen of `udid` shows (fake-xcrun.mjs): 1206 x 2622. */
export function fakeJpeg(udid) {
  const screen = fs.readFileSync(path.join(fixtures, "ios", "screen-1206x2622.jpg"));
  const text = Buffer.from(`fake ${udid}`);
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0, 0]);
  head.writeUInt16BE(text.length + 2, 4);
  return Buffer.concat([head, text, screen.subarray(2)]);
}

export const probedRuntimes = () =>
  JSON.parse(fs.readFileSync(path.join(fixtures, "xcode", "runtimes.json"), "utf8"));

export function fakeXcode(
  t,
  {
    xcode = { ...XCODE, license: true, firstLaunch: true, selected: DEVELOPER_DIR },
    runtimes = probedRuntimes(),
    simulators = [],
    iphones = [],
    teams = null,
  } = {},
) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fake-xcode-")));
  // node:test runs after hooks in the order they were added, and a hook that throws
  // skips the rest. Whoever runs the fake's tools (a bridge, `beforeCleanup`) was
  // set up later and is stopped here first: its polls would write into the folder
  // while it is removed. Then the fake's calls still running (one held by
  // `delayMs`, a runner) end, so none outlives the test.
  const users = [];
  t?.after(async () => {
    for (const stop of users.splice(0).reverse()) await stop();
    for (const { pid } of markedProcesses([`${dir}/`]))
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone in the meantime.
      }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const bin = path.join(dir, "bin");
  const state = path.join(dir, "state");
  const set = path.join(dir, "set");
  const diagnostics = path.join(dir, "DiagnosticReports");
  for (const folder of [bin, state, set, diagnostics]) fs.mkdirSync(folder);
  for (const name of [
    "xcrun",
    "xcodebuild",
    "xcode-select",
    "plutil",
    "defaults",
    "sips",
  ])
    fs.writeFileSync(
      path.join(bin, name),
      launcher("fake-xcrun.mjs", state, {
        AGENTPIER_FAKE_XCRUN_STATE: state,
        FAKE_XCODE_TOOL: name,
      }),
      { mode: 0o755 },
    );
  // Whole, then renamed: a fake call reading meanwhile never sees half a file.
  const write = (name, value) => {
    const temporary = path.join(state, `${name}.${process.pid}.tmp`);
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
    fs.renameSync(temporary, path.join(state, name));
  };
  const read = (name, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(state, name), "utf8"));
    } catch {
      return fallback;
    }
  };
  if (xcode) write("xcode.json", xcode);
  write("runtimes.json", runtimes);
  const all = { devices: {} };
  for (const runtime of runtimes.runtimes) all.devices[runtime.identifier] = [];
  write("devices.json", all);

  const fake = {
    dir,
    /** `stop()` ends what runs the fake's tools before its folder is removed. */
    beforeCleanup: (stop) => users.push(stop),
    bin,
    state,
    set,
    diagnostics,
    xcrun: path.join(bin, "xcrun"),
    env: {
      AGENTPIER_DEVICE_BRIDGE_XCRUN: path.join(bin, "xcrun"),
      AGENTPIER_DEVICE_BRIDGE_SIM_SET: set,
      AGENTPIER_DEVICE_BRIDGE_DIAGNOSTICS: diagnostics,
      // The fake usbmuxd's socket (`fakeUsbmuxd`), never the Mac's own.
      AGENTPIER_DEVICE_BRIDGE_USBMUXD: path.join(dir, "usbmuxd"),
      DEVELOPER_DIR,
    },
    devices: () => read("devices.json", { devices: {} }),
    device(udid) {
      for (const list of Object.values(fake.devices().devices))
        for (const entry of list) if (entry.udid === udid) return entry;
      return null;
    },
    /** Adds a simulator as Xcode would have made it; resolves its udid. */
    simulator({
      name,
      type = IPHONE_17,
      runtime = IOS_RUNTIME,
      state: simState = "Shutdown",
      available = true,
      udid = randomUUID().toUpperCase(),
    }) {
      const value = fake.devices();
      const dataPath = path.join(set, udid, "data");
      fs.mkdirSync(dataPath, { recursive: true });
      (value.devices[runtime] ??= []).push({
        dataPath,
        dataPathSize: 0,
        logPath: path.join(set, "logs", udid),
        udid,
        isAvailable: available,
        deviceTypeIdentifier: type,
        state: simState,
        name,
      });
      write("devices.json", value);
      return udid;
    },
    setState(udid, simState) {
      const value = fake.devices();
      for (const list of Object.values(value.devices))
        for (const entry of list) if (entry.udid === udid) entry.state = simState;
      write("devices.json", value);
    },
    apps: (udid) => read(`apps-${udid}.json`, {}),
    addApp(udid, app) {
      const value = fake.apps(udid);
      value[app.CFBundleIdentifier] = {
        ApplicationType: "User",
        running: null,
        ...app,
      };
      write(`apps-${udid}.json`, value);
    },
    logs: (udid, text) => fs.writeFileSync(path.join(state, `logs-${udid}.txt`), text),
    urls: (udid) => {
      try {
        return fs
          .readFileSync(path.join(state, `urls-${udid}.txt`), "utf8")
          .split("\n")
          .filter(Boolean);
      } catch {
        return [];
      }
    },
    behave: (value) => write("behaviour.json", value),
    xcode: (value) =>
      value ? write("xcode.json", value) : fs.rmSync(path.join(state, "xcode.json")),
    calls() {
      try {
        return fs
          .readFileSync(path.join(state, "calls.jsonl"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    },
    /** The simctl subcommands called so far, with their arguments after --set. */
    simctlCalls: () =>
      fake
        .calls()
        .filter((call) => call.tool === "xcrun" && call.argv[0] === "simctl")
        .map((call) => call.argv.slice(3)),
  };
  Object.assign(fake, {
    iphones: () => read("iphones.json", []),
    /** Adds iPhone `entry.udid`, or changes the fields `entry` names. */
    iphone(entry) {
      const list = fake.iphones();
      const found = list.find((phone) => phone.udid === entry.udid);
      if (found) Object.assign(found, entry);
      else list.push({ name: "Test iPhone", os: "27.2.1", transport: "wired", ...entry });
      write("iphones.json", list);
    },
    unplug: (udid) => fake.iphone({ udid, transport: null }),
    /** iPhone `udid` as the fake has it now. */
    phone: (udid) => fake.iphones().find((entry) => entry.udid === udid) ?? null,
    /**
     * Installs app `{ bundleId, name, developer?, system?, console? }` on iPhone
     * `udid` (`developer: false`: an App Store app; `console`: what it prints).
     */
    iphoneApp(udid, { console: text, ...app }) {
      const phone = fake.phone(udid);
      fake.iphone({
        udid,
        apps: [
          ...(phone.apps ?? []).filter((entry) => entry.bundleId !== app.bundleId),
          { developer: true, ...app },
        ],
        ...(text !== undefined && {
          console: { ...phone.console, [app.bundleId]: text },
        }),
      });
    },
    /** Adds crash report `{ path, bugType?, modified, text, link? }` to iPhone `udid`. */
    crash(udid, crash) {
      const phone = fake.phone(udid);
      fake.iphone({
        udid,
        crashes: [...(phone.crashes ?? []), { bugType: "309", ...crash }],
      });
    },
    /** The data container folder of app `bundleId` on iPhone `udid`. */
    container: (udid, bundleId) => path.join(state, "containers", udid, bundleId),
    setTeams(list) {
      const value = read("xcode-defaults.json", {});
      if (list)
        value.IDEProvisioningTeamByIdentifier = {
          "0A1B2C3D-0000-4000-8000-000000000001": list.map((team) => ({
            isFreeProvisioningTeam: team.free ? 1 : 0,
            teamID: team.id,
            teamName: team.name,
            teamType: "Individual",
          })),
        };
      else delete value.IDEProvisioningTeamByIdentifier;
      write("xcode-defaults.json", value);
    },
    /** The devicectl calls so far, without the global flags. */
    devicectlCalls: () =>
      fake
        .calls()
        .filter((call) => call.tool === "xcrun" && call.argv[0] === "devicectl")
        .map((call) => call.argv.slice(1, call.argv.indexOf("--quiet"))),
    /** The xcodebuild calls of WebDriverAgent's device build and test sessions. */
    xcodebuildCalls: (verb) =>
      fake
        .calls()
        .filter(
          (call) =>
            (call.tool === "xcodebuild" && call.argv[0] === verb) ||
            (call.tool === "xcrun" &&
              call.argv[0] === "xcodebuild" &&
              call.argv[1] === verb),
        ),
    /** wda-build.json and wda-session.json (fake-xcodebuild-device.mjs). */
    behaveBuild: (value) => write("wda-build.json", value),
    behaveSession: (value) => write("wda-session.json", value),
    /** The phones registered in each team, `{ <team>: [udid] }`. */
    registered: () => read("wda-registered.json", {}),
    /** The bundle ids of AgentPier's runner apps on phone `udid`. */
    installed: (udid) => read(`installed-${udid}.json`, []),
  });
  for (const entry of simulators) fake.simulator(entry);
  for (const entry of iphones) fake.iphone(entry);
  if (teams) fake.setTeams(teams);
  return fake;
}

/** WebDriverAgent's runner as the bridge installs it (fake-wda.mjs answers for it). */
export const WDA_BUNDLE = "com.facebook.WebDriverAgentRunner.xctrunner";

/**
 * A stand-in for WDA's prebuilt simulator runner: a zip of
 * `WebDriverAgentRunner-Runner.app` (an Info.plist the fake plutil reads and an
 * executable), `extra` entries added, and the manifest that pins it at
 * `https://github.com/…` for `arch`. `version` names the pin.
 */
export async function fakeWdaRunner({
  arch = "arm64",
  version = iosManifest.wda.version,
  extra = [],
} = {}) {
  const app = iosManifest.wda.app;
  const files = [
    {
      name: `${app}/Info.plist`,
      content: JSON.stringify({
        CFBundleIdentifier: WDA_BUNDLE,
        CFBundleName: "WebDriverAgentRunner-Runner",
        CFBundleExecutable: "WebDriverAgentRunner-Runner",
        CFBundleSupportedPlatforms: ["iPhoneSimulator"],
      }),
      mode: 0o644,
    },
    { name: `${app}/WebDriverAgentRunner-Runner`, content: "fake runner", mode: 0o755 },
    ...extra,
  ];
  const bytes = await zip(files);
  const url = `https://github.com/appium/WebDriverAgent/releases/download/v${version}/WebDriverAgentRunner-Build-Sim-${arch}.zip`;
  const runner = {
    url,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    files: files.length,
    expandedBytes: files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0),
  };
  return {
    bytes,
    runner,
    manifest: {
      ...iosManifest,
      wda: { ...iosManifest.wda, version, runners: { [arch]: runner } },
      // Fast frames for tests.
      mjpeg: { framerate: 50, quality: 50, scaling: 50 },
    },
  };
}

/**
 * A fetch for GitHub's release downloads: each url of `served` (url -> bytes) is
 * redirected to `release-assets.githubusercontent.com` as GitHub does, and answered
 * there. `requests` lists every address asked.
 */
export function releaseFetch(served) {
  const requests = [];
  const fetchImpl = async (url, { signal } = {}) => {
    requests.push(url);
    signal?.throwIfAborted();
    const parsed = new URL(url);
    if (parsed.hostname === "github.com" && served.has(url))
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://release-assets.githubusercontent.com/asset?from=${encodeURIComponent(url)}`,
        },
      });
    if (parsed.hostname === "release-assets.githubusercontent.com") {
      const bytes = served.get(parsed.searchParams.get("from"));
      if (bytes) return new Response(bytes, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch: fetchImpl, requests };
}

/**
 * A stand-in for WebDriverAgent's tag archive, the source a bridge builds for real
 * iPhones (fake-xcodebuild-device.mjs builds it): `WebDriverAgent-<version>/` with
 * the project folder, `extra` entries added, and the manifest that pins it.
 */
export async function fakeWdaSource({
  version = iosManifest.wda.version,
  extra = [],
} = {}) {
  const top = `WebDriverAgent-${version}`;
  const files = [
    {
      name: `${top}/WebDriverAgent.xcodeproj/project.pbxproj`,
      content: "// fake project\n",
      mode: 0o644,
    },
    { name: `${top}/LICENSE`, content: "BSD-3-Clause\n", mode: 0o644 },
    ...extra,
  ];
  const bytes = await zip(files);
  const source = {
    version,
    url: `https://github.com/appium/WebDriverAgent/archive/refs/tags/v${version}.zip`,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    files: files.length,
    expandedBytes: files.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0),
    top,
    hosts: ["github.com", "codeload.github.com"],
  };
  return { bytes, source, manifest: { ...iosManifest, wdaSource: source } };
}

/**
 * A fetch for GitHub's tag archives: each url of `served` is redirected to
 * codeload.github.com as GitHub does, and answered there. `requests` lists every
 * address asked.
 */
export function archiveFetch(served) {
  const requests = [];
  const fetchImpl = async (url, { signal } = {}) => {
    requests.push(url);
    signal?.throwIfAborted();
    const parsed = new URL(url);
    if (parsed.hostname === "github.com" && served.has(url))
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://codeload.github.com/zip?from=${encodeURIComponent(url)}`,
        },
      });
    if (parsed.hostname === "codeload.github.com") {
      const bytes = served.get(parsed.searchParams.get("from"));
      if (bytes) return new Response(bytes, { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetch: fetchImpl, requests };
}

/**
 * The fake usbmuxd (tests/fixtures/fake-usbmuxd.mjs) over `fake`'s state, on a
 * socket in its folder, closed after the test. `env` points the bridge at it;
 * `route(udid, devicePort, port)` makes a phone port reach a local one, `log()`
 * reads its requests.
 */
export async function fakeUsbmuxd(t, fake) {
  const { startFakeUsbmuxd } = await import("../fixtures/fake-usbmuxd.mjs");
  const socketPath = path.join(fake.dir, "usbmuxd");
  const server = startFakeUsbmuxd({ socketPath, state: fake.state });
  await server.ready;
  t?.after(() => server.close());
  const file = (name) => path.join(fake.state, name);
  return {
    socketPath,
    env: { AGENTPIER_DEVICE_BRIDGE_USBMUXD: socketPath },
    route(udid, devicePort, port) {
      let ports = {};
      try {
        ports = JSON.parse(fs.readFileSync(file("ports.json"), "utf8"));
      } catch {}
      ports[udid] = { ...ports[udid], [String(devicePort)]: port };
      fs.writeFileSync(file("ports.json"), JSON.stringify(ports));
    },
    log() {
      try {
        return fs
          .readFileSync(file("usbmux-log.jsonl"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    },
    close: () => server.close(),
  };
}
