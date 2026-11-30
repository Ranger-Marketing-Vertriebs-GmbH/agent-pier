// A device bridge computer as a process, for browser tests and the measurement
// script's own check: the real client (client/main.js `pair`, then `start`) with
// the fake adb (fake-adb.mjs) as the computer's adb of the pinned version.
//
//   node tests/fixtures/fake-bridge.mjs --url <AgentPier> --code <CODE> --state <dir>
//
// `<dir>` is the fake adb's state folder: the caller plugs phones in by writing
// `<dir>/phone-<serial>.json` (fake-adb.mjs). Everything else of the computer lives
// below `<dir>/computer`: its own AGENTPIER_DEVICE_BRIDGE_HOME (no autostart, never
// ~/.config), the adb server on a free private port with its own HOME (never
// ~/.android or port 5037). It runs until SIGTERM or SIGINT and exits with the
// client's code.
//
// With `--xcode <dir>` the computer is a Mac whose Xcode is the fake one in that
// folder (tests/helpers/fake-xcode.js, made by the caller, which changes its
// simulators through it): simctl on the fake's own simulator set, and the fake
// WebDriverAgent's runner (fake-wda.mjs) as the pinned download, served in this
// process and never fetched from the network. With `--wda-gate <file>` that
// download waits until the file exists, so the caller sees the time before
// WebDriverAgent is ready. Its iPhones are the fake's too (fake-devicectl.mjs).
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { main } from "../../server/features/device-bridges/client/main.js";
import { startIos } from "../../server/features/device-bridges/client/ios/ios.js";
import { startIphones } from "../../server/features/device-bridges/client/ios/iphones.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";
import {
  DEVELOPER_DIR,
  archiveFetch,
  fakeWdaRunner,
  fakeWdaSource,
  releaseFetch,
} from "../helpers/fake-xcode.js";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    code: { type: "string" },
    state: { type: "string" },
    name: { type: "string" },
    xcode: { type: "string" },
    "wda-gate": { type: "string" },
  },
});
if (!values.url || !values.code || !values.state) {
  console.error("Usage: fake-bridge.mjs --url <AgentPier> --code <CODE> --state <dir>");
  process.exit(2);
}
const state = path.resolve(values.state);
const computer = path.join(state, "computer");
const sdk = path.join(computer, "sdk", "platform-tools");
fs.mkdirSync(sdk, { recursive: true });
const fake = new URL("./fake-adb.mjs", import.meta.url).href;
fs.writeFileSync(
  path.join(sdk, "adb"),
  `#!${process.execPath}\n` +
    `process.env.FAKE_ANDROID_STATE = ${JSON.stringify(state)};\n` +
    `process.env.FAKE_ANDROID_ADB = ${JSON.stringify(androidManifest.platformTools.version)};\n` +
    `import(${JSON.stringify(fake)});\n`,
  { mode: 0o755 },
);
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port: free } = server.address();
      server.close(() => resolve(free));
    });
  });
const port = await freePort();
const env = {
  HOME: computer,
  PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
  AGENTPIER_DEVICE_BRIDGE_HOME: path.join(computer, "home"),
  AGENTPIER_DEVICE_BRIDGE_ADB_PORT: String(port),
  ANDROID_HOME: path.dirname(sdk),
  // Never this Mac's own simulators (client/ios/ios.js): the fake Xcode's, or none.
  ...(values.xcode
    ? {
        AGENTPIER_DEVICE_BRIDGE_XCRUN: path.join(values.xcode, "bin", "xcrun"),
        AGENTPIER_DEVICE_BRIDGE_SIM_SET: path.join(values.xcode, "set"),
        AGENTPIER_DEVICE_BRIDGE_DIAGNOSTICS: path.join(values.xcode, "DiagnosticReports"),
        // The fake usbmuxd's socket (tests/helpers/fake-xcode.js `fakeUsbmuxd`),
        // never the Mac's own.
        AGENTPIER_DEVICE_BRIDGE_USBMUXD: path.join(values.xcode, "usbmuxd"),
        DEVELOPER_DIR,
      }
    : { AGENTPIER_DEVICE_BRIDGE_IOS: "off" }),
};
// The fake Mac's iOS side: the fake runner as the pinned download, fast polls, and
// WebDriverAgent's ports from free ones of this machine.
let ios = null;
if (values.xcode) {
  const runner = await fakeWdaRunner();
  const host = releaseFetch(new Map([[runner.runner.url, runner.bytes]]));
  const gate = values["wda-gate"];
  const fetch = async (url, options) => {
    while (gate && !fs.existsSync(gate))
      await new Promise((resolve) => setTimeout(resolve, 100));
    return host.fetch(url, options);
  };
  const ports = [await freePort(), await freePort()].sort((a, b) => a - b);
  // The iPhones' UI driver is built from a fake source archive, never GitHub's.
  const source = await fakeWdaSource();
  const sourceHost = archiveFetch(new Map([[source.source.url, source.bytes]]));
  ios = {
    // AgentPier keeps simulators only from a hello that names darwin.
    hostOs: "darwin",
    startIos: (options) =>
      startIos({
        ...options,
        platform: "darwin",
        pollMs: 250,
        manifest: runner.manifest,
        fetch,
        arch: "arm64",
        wdaPorts: ports,
      }),
    // Fast polls only when the caller plugged iPhones in (fake-devicectl.mjs).
    startIphones: (options) =>
      startIphones({
        ...options,
        platform: "darwin",
        manifest: source.manifest,
        fetch: sourceHost.fetch,
        pollMs: fs.existsSync(path.join(values.xcode, "state", "iphones.json"))
          ? 250
          : 10_000,
      }),
  };
}
const plain = new URL(values.url).protocol === "http:";
const paired = await main(
  [
    "pair",
    values.code,
    "--url",
    values.url,
    "--name",
    values.name ?? "Fake bridge",
    "--no-autostart",
    "--accept-android-terms",
    ...(plain ? ["--accept-plain-http"] : []),
  ],
  { env, ...ios },
);
if (paired !== 0) process.exit(paired);
const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => stop.abort(signal));
process.exitCode = await main(["start"], { env, signal: stop.signal, ...ios });
setTimeout(() => process.exit(), 2000).unref();
