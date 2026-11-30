import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { main } from "../../server/features/device-bridges/client/main.js";
import { startAndroid } from "../../server/features/device-bridges/client/android.js";
import { startIos } from "../../server/features/device-bridges/client/ios/ios.js";
import { startIphones } from "../../server/features/device-bridges/client/ios/iphones.js";
import {
  bridgeHome,
  readConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";
import { applicationFixture } from "./application.js";
import { launcher } from "./fake-android-sdk.js";
import { archiveFetch, fakeWdaSource } from "./fake-xcode.js";
import { until } from "./live-hub-subscriber.js";

/*
 * A device bridge computer inside the test process: the real client
 * (client/main.js `pair` and `start`, so runLink with the real adb channels,
 * tracker and adb tools) against the application fixture `f`, with the fake adb
 * (tests/fixtures/fake-adb.mjs) as the computer's system adb of the pinned
 * version. Its home is a temp folder (AGENTPIER_DEVICE_BRIDGE_HOME), its adb server
 * listens on a private free port, and nothing reaches ~/.config, ~/.android, port
 * 5037, launchd or systemd.
 *
 * - `phone(serial, fields)` plugs in (or changes) a phone: `{ state, serialno,
 *   model, manufacturer, release, sdk, transport, locked }`; `unplug(serial)`.
 * - `start()` runs `start` until `stop()`; `online()` waits for the link.
 * - `dropLink()` destroys the socket without a close frame, as a laptop that went
 *   to sleep or lost its network; the client dials again by itself.
 * - `device(serialno)` is the phone's fake device (fake-android-device.mjs).
 * - `xcode` (tests/helpers/fake-xcode.js) makes it a Mac with that fake Xcode, its
 *   simulators in the fake's own set. Without it the bridge serves no simulators
 *   (AGENTPIER_DEVICE_BRIDGE_IOS=off), so it never reaches this Mac's own. `ios`
 *   adds options of startIos (client/ios/ios.js): `pollMs`, `manifest`, `fetch`,
 *   `arch`, `wdaPorts`. The Mac serves the fake's iPhones too (client/ios/iphones.js,
 *   fake-devicectl.mjs), on any system, polled fast only when the fake has iPhones
 *   at the start; `wdaPorts` and `wdaStartMs` reach their runners as well.
 */
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

export async function fakeBridge(
  t,
  f,
  {
    phones = [],
    name = "Desk Mac",
    systemAdb = true,
    android = null,
    xcode = null,
    ios = {},
  } = {},
) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fake-bridge-")));
  const state = path.join(dir, "fake-state");
  const sdk = path.join(dir, "sdk");
  fs.mkdirSync(state);
  fs.mkdirSync(path.join(sdk, "platform-tools"), { recursive: true });
  if (systemAdb)
    fs.writeFileSync(
      path.join(sdk, "platform-tools", "adb"),
      launcher("fake-adb.mjs", state, {
        FAKE_ANDROID_ADB: androidManifest.platformTools.version,
      }),
      { mode: 0o755 },
    );
  const adbPort = await freePort();
  const env = {
    HOME: dir,
    AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own"),
    AGENTPIER_DEVICE_BRIDGE_ADB_PORT: String(adbPort),
    ANDROID_HOME: sdk,
    PATH: [path.dirname(process.execPath), "/usr/bin", "/bin"].join(":"),
    ...(xcode ? xcode.env : { AGENTPIER_DEVICE_BRIDGE_IOS: "off" }),
  };
  const home = bridgeHome(env);
  const lines = [];
  const output = { write: (text) => lines.push(String(text)) };
  const sockets = [];
  class TappedWebSocket extends WebSocket {
    constructor(url, options) {
      super(url, options);
      sockets.push(this);
    }
  }
  const deps = () => ({
    env,
    stdout: output,
    stderr: output,
    stdin: { isTTY: false },
    hostname: () => "desk.local",
    WebSocketImpl: TappedWebSocket,
    // `android` replaces what the Android side downloads with (a manifest and fetch).
    ...(android && {
      startAndroid: (options) => startAndroid({ ...options, ...android }),
    }),
    // A fake Mac on any system: AgentPier keeps simulators only from darwin.
    ...(xcode && {
      hostOs: "darwin",
      startIos: (options) => startIos({ ...options, platform: "darwin", ...ios }),
      // Fast polls only for a test that plugs iPhones in; otherwise the bridge's own
      // 10 s, so other tests do not spend their time on devicectl.
      startIphones: async (options) => {
        // The iPhones' UI driver is built from a fake source archive, never GitHub's.
        const source = await fakeWdaSource();
        return startIphones({
          ...options,
          platform: "darwin",
          manifest: source.manifest,
          fetch: archiveFetch(new Map([[source.source.url, source.bytes]])).fetch,
          pollMs: xcode.iphones().length ? (ios.pollMs ?? 500) : 10_000,
          // The iPhones' forwards on ports of the test's own, never 47700-47799.
          ...(ios.wdaPorts && { wdaPorts: ios.wdaPorts }),
          ...(ios.wdaStartMs && { wdaStartMs: ios.wdaStartMs }),
        });
      },
    }),
  });
  const phone = (serial, fields) =>
    fs.writeFileSync(path.join(state, `phone-${serial}.json`), JSON.stringify(fields));
  const unplug = (serial) =>
    fs.rmSync(path.join(state, `phone-${serial}.json`), { force: true });
  for (const entry of phones) phone(entry.serial, entry);

  const made = await f.request("/api/devices/bridges/pairing", { method: "POST" });
  assert.equal(made.status, 201);
  const { code } = await made.json();
  const paired = await main(
    [
      "pair",
      code,
      "--url",
      f.url,
      "--name",
      name,
      "--no-autostart",
      "--accept-android-terms",
    ],
    deps(),
  );
  assert.equal(paired, 0, lines.join(""));
  const config = readConfig(home);
  let running = null;
  let controller = null;
  const bridge = {
    dir,
    state,
    home,
    env,
    adbPort,
    config,
    bridgeId: config.bridgeId,
    log: () => lines.join(""),
    phone,
    unplug,
    /** Runs `start` until stop(); resolves at once. */
    start() {
      controller = new AbortController();
      running = main(["start"], { ...deps(), signal: controller.signal });
      return bridge;
    },
    async online(ms = 20_000) {
      await until(() => f.application.deviceBridges.hub.online(bridge.bridgeId), ms);
      return bridge;
    },
    async stop() {
      controller?.abort("SIGTERM");
      const code = await running;
      running = null;
      return code;
    },
    /** The socket goes without a close frame; the server sees it end. */
    dropLink() {
      const socket = sockets.at(-1);
      socket?._socket?.destroy();
    },
    /** The adb calls so far, as fake-adb.mjs records them. */
    calls() {
      const file = path.join(state, "adb-calls.jsonl");
      if (!fs.existsSync(file)) return [];
      return fs
        .readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    /** The fake device of phone `serialno`. */
    deviceFile: (serialno) => path.join(state, `device-phone-${serialno}.json`),
    device(serialno) {
      try {
        return JSON.parse(fs.readFileSync(bridge.deviceFile(serialno), "utf8"));
      } catch {
        return null;
      }
    },
  };
  // The fake Xcode's cleanup runs before this one; the bridge stops first there.
  xcode?.beforeCleanup(async () => {
    if (running) await bridge.stop();
  });
  t.after(async () => {
    if (running) await bridge.stop();
    for (const socket of sockets) socket.terminate();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return bridge;
}

/** The pinned scrcpy server as the fake device runs it, and a fetch that serves it. */
export function fakeKit() {
  const manifest = structuredClone(androidManifest);
  const { version } = manifest.scrcpy;
  const bytes = Buffer.from(`fake-scrcpy-server ${version}\n`);
  const url = `https://github.com/Genymobile/scrcpy/releases/download/v${version}/scrcpy-server-v${version}`;
  const file = {
    url,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    file: "scrcpy-server",
    files: 1,
    expandedBytes: bytes.length,
  };
  manifest.scrcpy.archives = { "darwin-arm64": file, "linux-x64": file };
  const requests = [];
  const fetchImpl = async (target) => {
    requests.push(target);
    return target === url ? new Response(bytes) : new Response("no", { status: 404 });
  };
  return { manifest, fetchImpl, requests };
}

export const pixel = Object.freeze({
  serial: "PIXEL7USB",
  state: "device",
  serialno: "PIXEL7SERIAL",
  model: "Pixel 7",
  manufacturer: "Google",
  release: "16",
  sdk: "36",
  transport: "usb",
});

/**
 * An application with a paired, online fake bridge whose phone `pixel` is found:
 * `{ f, bridge, kit, add(body), found() }`. `add` is the owner's POST of a phone.
 */
export async function bridgeApp(t, { phones = [pixel], app = {} } = {}) {
  const kit = fakeKit();
  const f = await applicationFixture(t, {
    ...app,
    deviceBridges: {
      kit: { manifest: kit.manifest, fetchImpl: kit.fetchImpl },
      ...app.deviceBridges,
    },
  });
  const bridge = await fakeBridge(t, f, { phones });
  await bridge.start().online();
  const { hub } = f.application.deviceBridges;
  if (phones.length)
    await until(() => hub.found(bridge.bridgeId).length === phones.length, 10_000);
  const add = async (body) => {
    const response = await f.request(`/api/devices/bridges/${bridge.bridgeId}/phones`, {
      method: "POST",
      body,
    });
    return { status: response.status, body: await response.json() };
  };
  const found = () =>
    f.application.deviceBridges
      .view()
      .bridges.find((entry) => entry.id === bridge.bridgeId).found;
  return { f, bridge, kit, hub, add, found };
}
