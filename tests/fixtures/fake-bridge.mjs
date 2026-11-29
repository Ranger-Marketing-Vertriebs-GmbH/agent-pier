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
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "node:util";
import { main } from "../../server/features/device-bridges/client/main.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    code: { type: "string" },
    state: { type: "string" },
    name: { type: "string" },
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
const port = await new Promise((resolve) => {
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    const { port: free } = server.address();
    server.close(() => resolve(free));
  });
});
const env = {
  HOME: computer,
  PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
  AGENTPIER_DEVICE_BRIDGE_HOME: path.join(computer, "home"),
  AGENTPIER_DEVICE_BRIDGE_ADB_PORT: String(port),
  ANDROID_HOME: path.dirname(sdk),
  // Never this Mac's own simulators (client/ios/ios.js).
  AGENTPIER_DEVICE_BRIDGE_IOS: "off",
};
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
  { env },
);
if (paired !== 0) process.exit(paired);
const stop = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => stop.abort(signal));
process.exitCode = await main(["start"], { env, signal: stop.signal });
setTimeout(() => process.exit(), 2000).unref();
