import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { IPHONE_REQUEST_BUDGET_MS } from "../../protocol/ios-budgets.js";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { isIphoneUdid } from "./devicectl.js";
import { checkMaxBytes, checkUi } from "./ios-guards.js";
import { IPHONE_UI_KEYS } from "./iphone-driver.js";
import { IphoneRunners } from "./iphone-runner.js";
import { usbmux as makeUsbmux } from "./usbmux.js";
import { wdaDeviceBuild } from "./wda-device-build.js";
import { runTool, xcodeTools } from "./simctl.js";
import { wdaOps } from "./wda-ops.js";
import { WDA_PORTS } from "./wda-runner.js";

/*
 * The screen of a bridge Mac's real iPhones through WebDriverAgent: the build
 * (wda-device-build.js), one runner per phone (iphone-runner.js) and what
 * AgentPier asks of them, each checked here first. Coordinates are pixels.
 *
 * Requests (an iPhone's udid, ios-router.js):
 *
 *   ios.prepare { target: "iphone", retry? } -> { wda: { version, state, problem } }
 *       builds the runner for the first ready USB phone, answers at once; `retry`
 *       after a failure
 *   ios.ui.screen { udid }                   -> { width, height, scale }
 *   ios.ui.tap { udid, x, y, long? }         -> {}
 *   ios.ui.swipe { udid, from, to, ms }      -> {}
 *   ios.ui.type { udid, text }               -> {}
 *   ios.ui.key { udid, key: "homescreen" | "volumeUp" | "volumeDown" } -> {}
 *       ("lock" is DEVICE_KEY_NOT_SUPPORTED: a passcode phone locked by AgentPier
 *       could not be unlocked again)
 *   ios.forget { udid }                      -> { removed }
 *       drops what the bridge keeps of the phone (`onForget`: the consoles of the
 *       apps it launched), ends the runner and removes AgentPier's runner app
 *
 * Channel `ios` operations (stream 0 from the bridge):
 *
 *   screenshot { udid, type?: "png" | "jpeg" }
 *                                      WDA's PNG, then `exit { code: 0 }`; "jpeg"
 *                                      that PNG converted on the Mac (`sips -s
 *                                      format jpeg`, in the run folder, deleted
 *                                      after), for a screen whose PNG is too big
 *   source { udid, maxBytes? }         WDA's tree as it sent it, then `exit`
 *   video { udid }                     `[u32 BE length][jpeg]` per frame until
 *                                      AgentPier closes the channel; the phone
 *                                      going away closes it with the code
 *
 * Every request is answered within IPHONE_REQUEST_BUDGET_MS, at most
 * MAX_IPHONE_CHANNELS channels are open at once (DEVICE_BRIDGE_BUSY), and a udid
 * the tracker does not list (after one fresh read) is DEVICE_IPHONE_DISCONNECTED.
 */
export const MAX_IPHONE_CHANNELS = 4;
const MAX_SOURCE_BYTES = 16 << 20;
export const IPHONE_WDA_REQUESTS = Object.freeze([
  "ios.prepare",
  "ios.ui.screen",
  "ios.ui.tap",
  "ios.ui.swipe",
  "ios.ui.type",
  "ios.ui.key",
  "ios.forget",
]);
export const IPHONE_WDA_CHANNELS = Object.freeze(["screenshot", "source", "video"]);

const refused = () => bridgeError("DEVICE_BRIDGE_VERB_REFUSED");

function withinBudget(work, ms) {
  let timer;
  const over = new Promise((_, reject) => {
    timer = setTimeout(() => reject(bridgeError("DEVICE_BRIDGE_TIMEOUT")), ms);
    timer.unref?.();
  });
  return Promise.race([work, over]).finally(() => clearTimeout(timer));
}

export function iphoneWda({
  home,
  env = process.env,
  xcode,
  team,
  devicectl,
  tracker,
  manifest = iosManifest,
  fetch: fetchImpl = globalThis.fetch,
  usbmux = makeUsbmux({ env }),
  ports = WDA_PORTS,
  startMs,
  forgetUninstallMs,
  budgets = IPHONE_REQUEST_BUDGET_MS,
  spawn,
  signal,
  run = runTool,
  runDir = path.join(home.cache, "ios-device-run"),
  onChange = () => {},
  onForget = () => {},
  log = () => {},
}) {
  const build = wdaDeviceBuild({
    home,
    xcode,
    team,
    manifest,
    fetch: fetchImpl,
    onChange,
    log,
    signal,
    ...(spawn && { spawn }),
  });
  const runners = new IphoneRunners({
    build,
    devicectl,
    usbmux,
    tracker,
    home,
    xcodeEnv: () => xcode()?.env ?? env,
    manifest,
    ports,
    ...(startMs && { startMs }),
    ...(forgetUninstallMs && { forgetUninstallMs }),
    ...(spawn && { spawn }),
    log,
  });
  // Test sessions an earlier run left (it ended without its stop).
  runners.reclaim();
  const firstReady = () =>
    tracker.list().find((phone) => phone.state === "ready" && phone.transport === "usb");
  const shared = wdaOps({
    runners,
    setup: {
      ensure: ({ retry }) => {
        const phone = firstReady();
        if (phone) build.ensure({ udid: phone.udid, retry });
      },
      capability: () => build.capability(),
    },
  });
  const udidOf = async (message) => {
    if (!isIphoneUdid(message.udid)) throw refused();
    if (!tracker.get(message.udid)) await tracker.refresh().catch(() => {});
    if (!tracker.get(message.udid)) throw bridgeError("DEVICE_IPHONE_DISCONNECTED");
    return message.udid;
  };
  const checked = async (type, message) => {
    if (type === "ios.prepare") return { retry: message.retry === true };
    const udid = await udidOf(message);
    if (type === "ios.forget") return { udid };
    if (type === "ios.ui.key") {
      if (message.key === "lock") throw bridgeError("DEVICE_KEY_NOT_SUPPORTED");
      if (!IPHONE_UI_KEYS.includes(message.key)) throw refused();
      return { udid, key: message.key };
    }
    return { udid, ...checkUi(type, message) };
  };
  const handlers = {
    ...Object.fromEntries(
      ["ios.prepare", "ios.ui.screen", "ios.ui.tap", "ios.ui.swipe", "ios.ui.type"].map(
        (type) => [type, (args) => shared[type.slice(4)](args)],
      ),
    ),
    "ios.ui.key": ({ udid, key }) => runners.use(udid, (runner) => runner.key(key)),
    "ios.forget": ({ udid }) => {
      // The bridge's own memory of the phone (the consoles of the apps it
      // launched, iphone-ops.js) goes first; then its runner and runner app.
      onForget(udid);
      return runners.forget(udid);
    },
  };
  const messages = Object.fromEntries(
    IPHONE_WDA_REQUESTS.map((type) => [
      type,
      (message) =>
        withinBudget(
          (async () => handlers[type](await checked(type, message)))(),
          budgets[type.slice(4)],
        ),
    ]),
  );
  // `png` as a JPEG, through sips on files of the run folder that go afterwards.
  const jpegOf = async (png) => {
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const name = path.join(runDir, `shot-${randomBytes(8).toString("hex")}`);
    try {
      fs.writeFileSync(`${name}.png`, png, { mode: 0o600, flag: "wx" });
      const { sips } = xcodeTools(env);
      const answer = await run(
        sips,
        ["-s", "format", "jpeg", `${name}.png`, "--out", `${name}.jpg`],
        { env, timeoutMs: 20_000 },
      );
      if (answer.code !== 0) throw bridgeError("DEVICE_IPHONE_DRIVER_FAILED", "jpeg");
      return fs.readFileSync(`${name}.jpg`);
    } finally {
      fs.rmSync(`${name}.png`, { force: true });
      fs.rmSync(`${name}.jpg`, { force: true });
    }
  };
  const channels = {
    async screenshot(channel, { udid, type }) {
      const png = await runners.use(udid, (runner) => runner.screenshot());
      const image = type === "jpeg" ? await jpegOf(png) : png;
      const out = channel.stream(0);
      out.on("error", () => {});
      out.end(image);
      channel.exitWith({ code: 0 }).catch(() => {});
    },
    source: (channel, args) => shared.source(channel, args),
    video: (channel, args) => shared.video(channel, args),
  };
  let open = 0;
  return {
    build,
    runners,
    messages,
    /** Whether `op` is a screen channel operation of this module. */
    serves: (op) => IPHONE_WDA_CHANNELS.includes(op),
    async open(channel, message) {
      if (open >= MAX_IPHONE_CHANNELS) throw bridgeError("DEVICE_BRIDGE_BUSY");
      open++;
      channel.closed.then(
        () => open--,
        () => open--,
      );
      const udid = await udidOf(message);
      if (message.op === "screenshot") {
        if (![undefined, "png", "jpeg"].includes(message.type)) throw refused();
        return channels.screenshot(channel, { udid, type: message.type });
      }
      if (message.op === "source")
        return channels.source(channel, {
          udid,
          maxBytes:
            message.maxBytes === undefined
              ? MAX_SOURCE_BYTES
              : checkMaxBytes(message.maxBytes, MAX_SOURCE_BYTES),
        });
      return channels.video(channel, { udid });
    },
    /**
     * Opens `url` on phone `udid` through its running runner: true when done,
     * false while no runner runs there (it is not started for this).
     */
    async openUrl(udid, url) {
      const runner = runners.running(udid);
      if (!runner) return false;
      await runner.openUrl(url);
      return true;
    },
    listChanged: (list) => runners.listChanged(list),
    stop: () => runners.endAll(),
  };
}
