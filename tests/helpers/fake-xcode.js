import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { iosManifest } from "../../server/features/devices/ios-manifest.js";
import { launcher, zip } from "./fake-android-sdk.js";

/*
 * A fake Xcode for the device bridge's iOS side: a folder with launchers named
 * `xcrun`, `xcodebuild`, `xcode-select` and `plutil` for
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
 */
const fixtures = fileURLToPath(new URL("../fixtures/", import.meta.url));
export const IOS_RUNTIME = "com.apple.CoreSimulator.SimRuntime.iOS-26-5";
export const IPHONE_17 = "com.apple.CoreSimulator.SimDeviceType.iPhone-17";
export const XCODE = { version: "26.6", build: "17F113" };
export const DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer";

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
  } = {},
) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fake-xcode-")));
  t?.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "bin");
  const state = path.join(dir, "state");
  const set = path.join(dir, "set");
  const diagnostics = path.join(dir, "DiagnosticReports");
  for (const folder of [bin, state, set, diagnostics]) fs.mkdirSync(folder);
  for (const name of ["xcrun", "xcodebuild", "xcode-select", "plutil"])
    fs.writeFileSync(
      path.join(bin, name),
      launcher("fake-xcrun.mjs", state, {
        AGENTPIER_FAKE_XCRUN_STATE: state,
        FAKE_XCODE_TOOL: name,
      }),
      { mode: 0o755 },
    );
  const write = (name, value) =>
    fs.writeFileSync(path.join(state, name), `${JSON.stringify(value, null, 2)}\n`);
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
    bin,
    state,
    set,
    diagnostics,
    xcrun: path.join(bin, "xcrun"),
    env: {
      AGENTPIER_DEVICE_BRIDGE_XCRUN: path.join(bin, "xcrun"),
      AGENTPIER_DEVICE_BRIDGE_SIM_SET: set,
      AGENTPIER_DEVICE_BRIDGE_DIAGNOSTICS: diagnostics,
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
  for (const entry of simulators) fake.simulator(entry);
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
