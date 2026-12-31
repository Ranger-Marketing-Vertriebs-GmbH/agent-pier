// Measures a phone of a device bridge through a disposable AgentPier (AGENTPIER-515):
//
//   node scripts/measure-device-bridge.mjs --port <n> --host <bind address> [--rounds 30]
//        [--video-ms 10000] [--scrcpy-server <file>] [--adb-port 47690]
//
// It starts AgentPier with a temporary data folder on `--host` (network mode for any
// address but loopback; never port 4380), prints the pairing command for a bridge
// computer, waits for a bridge with a phone it can use, adds that phone, and runs
// `--rounds` of each measurement as the owner:
//   adb `shell true`, the UI overview, a tap, typing 30 ASCII characters and 30 with
//   umlauts, a screenshot (bytes and time), video for `--video-ms` (messages per
//   second, mean and p95 gap between them, bytes per second) and the owner's tap
//   through the takeover.
// It prints a Markdown table with p50 and p95 and removes its data folder.
// `--scrcpy-server <file>` takes scrcpy's server for phones from that file instead
// of downloading the pinned one (the fake's, in tests).
//
// With `--ios` it measures an iOS Simulator of a paired Mac instead: it waits for a
// Mac whose iOS Simulators are ready, creates a simulator of its own there
// ("measure-<hex>", deleted at the end, also on Ctrl-C and after a create whose
// answer did not come; `--udid <UDID>` adds that found simulator instead, boots and
// drives it, and leaves it booted and on the Mac), and runs `--rounds` of the UI overview
// (WebDriverAgent's source), a tap, typing 30 ASCII characters and 30 with umlauts
// and a screenshot through the bridge's typed operations, the live view's JPEG
// frames for `--video-ms` (frames per second, gaps, bytes per second) and the
// owner's tap through the takeover. `--sim-set <dir>` also times one
// `simctl --set <dir> list -j` poll on this computer (user and system CPU), for a
// Mac paired over loopback; no other simulator set is read.
//
// With `--iphone <UDID>` it measures a real iPhone connected to a paired Mac
// (scripts/measure-device-bridge-iphone.mjs): it waits until a Mac that can sign
// for iPhones lists that iPhone as ready, adds it (and forgets it at the end, which
// removes AgentPier's UI driver app from it), and runs the first screen request
// (the UI driver's build and start), `--rounds` of the UI overview, a tap on the
// status bar's corner, typing 30 ASCII characters and 30 with umlauts into the
// focused field (open one on the iPhone first, such as a new note) and a PNG
// screenshot, the live view's frames for `--video-ms` and the owner's tap through
// the takeover. On a Mac paired over loopback it also times one `devicectl list
// devices` poll (user and system CPU).
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { createApplication } from "../server/app.js";
import { androidManifest } from "../server/features/devices/android-manifest.js";
import { measureIos } from "./measure-device-bridge-ios.mjs";
import { iphoneInstructions, measureIphone } from "./measure-device-bridge-iphone.mjs";

const { values } = parseArgs({
  options: {
    port: { type: "string" },
    host: { type: "string", default: "127.0.0.1" },
    rounds: { type: "string", default: "30" },
    "video-ms": { type: "string", default: "10000" },
    "scrcpy-server": { type: "string" },
    "wait-ms": { type: "string", default: String(15 * 60_000) },
    // The bridge computer's adb port for the measurement, beside its paired bridge's.
    "adb-port": { type: "string", default: "47690" },
    ios: { type: "boolean", default: false },
    udid: { type: "string" },
    "sim-set": { type: "string" },
    iphone: { type: "string" },
  },
});
const port = Number(values.port);
const rounds = Number(values.rounds);
const videoMs = Number(values["video-ms"]);
if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 4380) {
  console.error("Give a free --port (1024 to 65535, not 4380).");
  process.exit(2);
}
if (!Number.isInteger(rounds) || rounds < 1) {
  console.error("--rounds is a whole number of 1 or more.");
  process.exit(2);
}
const host = values.host;
const adbPortAsked = Number(values["adb-port"]);
if (
  !Number.isInteger(adbPortAsked) ||
  adbPortAsked < 1024 ||
  adbPortAsked > 65535 ||
  adbPortAsked === 5037
) {
  console.error("--adb-port is a free port from 1024 to 65535, not 5037.");
  process.exit(2);
}
const loopback = /^(?:127\.\d+\.\d+\.\d+|localhost|::1)$/.test(host);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "measure-bridge-")));
const home = path.join(root, "home");
fs.mkdirSync(home, { mode: 0o700 });
process.once("exit", () => fs.rmSync(root, { recursive: true, force: true }));

// scrcpy's server for phones from a file of the caller's.
function kitFromFile(file) {
  const bytes = fs.readFileSync(file);
  const manifest = structuredClone(androidManifest);
  const url = manifest.scrcpy.archives["linux-x64"].url;
  const pinned = {
    ...manifest.scrcpy.archives["linux-x64"],
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    expandedBytes: bytes.length,
  };
  manifest.scrcpy.archives = { "darwin-arm64": pinned, "linux-x64": pinned };
  return {
    manifest,
    fetchImpl: async (target) =>
      target === url ? new Response(bytes) : new Response("no", { status: 404 }),
  };
}

const services = await createApplication({
  dataDir: path.join(root, "data"),
  home,
  port,
  updateCheck: false,
  planLimits: false,
  cliOAuthRun: async () => ({ stdout: "[]" }),
  ...(loopback ? {} : { network: { enabled: true, bind: host, hosts: [host] } }),
  ...(values["scrcpy-server"]
    ? { deviceBridges: { kit: kitFromFile(values["scrcpy-server"]) } }
    : {}),
  // Forgetting the measured iPhone waits for its Mac to remove the UI driver app
  // (the bridge bounds that at 60 s), before the AgentPier closes.
  ...(values.iphone ? { deviceBridges: { forgetWaitMs: 70_000 } } : {}),
});
await new Promise((resolve) => services.server.listen(port, host, resolve));
const url = `http://${host.includes(":") ? `[${host}]` : host}:${port}`;
const bridges = services.deviceBridges;
const { code } = bridges.pairing.createCode();
const plain = loopback ? "" : " --accept-plain-http";
console.log(`Disposable AgentPier at ${url}`);
console.log(`Pairing code: ${code}`);
console.log(
  values.iphone
    ? iphoneInstructions({ code, url, plain })
    : values.ios
      ? `On the Mac (a bridge home of its own, so its paired bridge keeps running):\n` +
        `  export AGENTPIER_DEVICE_BRIDGE_HOME=/tmp/bridge-measure AGENTPIER_DEVICE_BRIDGE_ADB_PORT=${adbPortAsked}\n` +
        `  agentpier-device-bridge pair ${code} --url ${url}${plain} --no-autostart\n` +
        `  agentpier-device-bridge start`
      : `On the bridge computer (stop its own paired bridge first: both would claim the phone):\n` +
        `  export AGENTPIER_DEVICE_BRIDGE_HOME=/tmp/bridge-measure AGENTPIER_DEVICE_BRIDGE_ADB_PORT=${adbPortAsked}\n` +
        `  agentpier-device-bridge pair ${code} --url ${url}${plain} --accept-android-terms --no-autostart\n` +
        `  agentpier-device-bridge start`,
);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deadline = Date.now() + Number(values["wait-ms"]);
if (values.iphone) {
  const code = await measureIphone(services, {
    rounds,
    videoMs,
    deadline,
    udid: values.iphone,
    over: loopback ? "loopback" : host,
    cpu: loopback && process.platform === "darwin",
  });
  await services.close();
  process.exit(code);
}
if (values.ios) {
  const code = await measureIos(services, {
    rounds,
    videoMs,
    deadline,
    udid: values.udid ?? null,
    simSet: values["sim-set"] ?? null,
    over: loopback ? "loopback" : host,
  });
  await services.close();
  process.exit(code);
}
let bridge = null;
let phone = null;
while (!phone) {
  if (Date.now() > deadline) {
    console.error("No bridge with a usable phone arrived.");
    await services.close();
    process.exit(1);
  }
  bridge = bridges.view().bridges.find((entry) => entry.online);
  phone = bridge?.found.find((entry) => entry.state === "device") ?? null;
  if (!phone) await sleep(250);
}
console.log(
  `Bridge ${bridge.name} (${bridge.os} ${bridge.arch}), phone ${phone.model || phone.identity} over ${phone.transport}.`,
);
const device = await bridges.addPhone(bridge.id, {
  identity: phone.identity,
  name: "Measured phone",
});
const id = device.id;
const owner = { kind: "owner" };
const { devices, deviceActions: actions, deviceLiveView: live } = services;

const rows = [];
const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
const ms = (value) => `${Math.round(value)} ms`;
async function measure(name, work, extra) {
  const times = [];
  const notes = [];
  for (let round = 0; round < rounds; round++) {
    const started = performance.now();
    const note = await work(round);
    times.push(performance.now() - started);
    if (note !== undefined) notes.push(note);
  }
  rows.push([
    name,
    ms(percentile(times, 50)),
    ms(percentile(times, 95)),
    extra?.(notes) ?? "",
  ]);
}

await measure("adb `shell true`", () =>
  devices.adb(id, ["shell", "true"], { caller: owner }),
);
await measure("UI overview", async () => {
  await actions.screen.read(id, { caller: owner, wait: "none" });
});
await measure("tap", () =>
  devices.adb(id, ["shell", "input tap 1 1"], { caller: owner }),
);
await measure("type 30 ASCII", () =>
  actions.typing.type(id, "abcdefghijklmnopqrstuvwxyz0123", { caller: owner }),
);
await measure("type 30 with umlauts", () =>
  actions.typing.type(id, "äöüßÄÖÜ äöüß grüße ÄÖÜ äöüßxy", { caller: owner }),
);
await measure(
  "screenshot",
  async () => {
    const shot = await devices.adb(id, ["exec-out", "screencap", "-p"], {
      caller: owner,
      encoding: "buffer",
      maxBytes: 16 << 20,
    });
    return shot.stdout.length;
  },
  (sizes) => `${Math.round(percentile(sizes, 50) / 1024)} KiB`,
);

// Video and the owner's tap through a takeover.
const arrivals = [];
let videoBytes = 0;
const view = live.subscribe(
  id,
  {
    state() {},
    frame() {},
    video(bytes) {
      arrivals.push(performance.now());
      videoBytes += bytes.length;
      return true;
    },
    drained: () => true,
    end() {},
  },
  { holder: "measurement" },
);
view.visible(true);
view.video(true);
await sleep(videoMs);
const gaps = arrivals.slice(1).map((at, index) => at - arrivals[index]);
const seconds = videoMs / 1000;
rows.push([
  `video ${seconds} s`,
  gaps.length ? ms(percentile(gaps, 50)) : "-",
  gaps.length ? ms(percentile(gaps, 95)) : "-",
  `${(arrivals.length / seconds).toFixed(1)} messages/s, mean gap ${gaps.length ? ms(gaps.reduce((a, b) => a + b, 0) / gaps.length) : "-"}, ${Math.round(videoBytes / seconds / 1024)} KiB/s`,
]);
view.take();
await measure("owner tap (takeover)", () => view.input({ type: "tap", x: 2, y: 2 }));
view.handBack();
view.close();

console.log(`\n| ${["What", "p50", "p95", "Notes"].join(" | ")} |`);
console.log(`| --- | --- | --- | --- |`);
for (const row of rows) console.log(`| ${row.join(" | ")} |`);
console.log(
  `\n${rounds} rounds each, ${bridge.os} ${bridge.arch} bridge over ${loopback ? "loopback" : host}.`,
);
await services.close();
process.exit(0);
