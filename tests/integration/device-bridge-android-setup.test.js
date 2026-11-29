import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startAndroid } from "../../server/features/device-bridges/client/android.js";
import { bridgeHome } from "../../server/features/device-bridges/client/bridge-home.js";
import {
  androidManifest,
  androidPlatform,
} from "../../server/features/devices/android-manifest.js";
import { applicationFixture } from "../helpers/application.js";
import { fakeBridge, pixel } from "../helpers/fake-bridge.js";
import { launcher, zip } from "../helpers/fake-android-sdk.js";
import { until } from "../helpers/live-hub-subscriber.js";

// How a bridge's Android side starts (client/android.js): online while Google's
// platform tools download, and a setup failure is a problem, not a crash.
const timeout = 120_000;
const key = androidPlatform();
const pinned = androidManifest.platformTools.version;

test(
  "the bridge is online with ADB_DOWNLOADING while the platform tools download, and serves the phone after",
  { timeout, skip: !key && "no pinned build here" },
  async (t) => {
    const f = await applicationFixture(t);
    const android = {};
    const bridge = await fakeBridge(t, f, { phones: [pixel], systemAdb: false, android });
    const bytes = await zip([
      {
        name: "platform-tools/adb",
        content: launcher("fake-adb.mjs", bridge.state, { FAKE_ANDROID_ADB: pinned }),
        mode: 0o755,
      },
    ]);
    const manifest = structuredClone(androidManifest);
    const url = `https://dl.google.com/android/repository/platform-tools-test-${key}.zip`;
    manifest.platformTools.archives[key] = {
      url,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
      top: "platform-tools",
      files: 1,
      expandedBytes: 1 << 20,
    };
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    android.manifest = manifest;
    android.fetch = async (target) => {
      await gate;
      return target === url ? new Response(bytes) : new Response("no", { status: 404 });
    };
    bridge.start();
    await bridge.online();
    const { hub } = f.application.deviceBridges;
    assert.deepEqual(hub.connection(bridge.bridgeId).hello.capabilities.android, {
      adb: null,
      problem: "ADB_DOWNLOADING",
    });
    release();
    await until(
      () => hub.connection(bridge.bridgeId)?.hello.capabilities.android.adb !== null,
      20_000,
    );
    assert.deepEqual(hub.connection(bridge.bridgeId).hello.capabilities.android, {
      adb: { version: pinned, origin: "bundled" },
      problem: null,
    });
    await until(() => hub.route(bridge.bridgeId, "PIXEL7SERIAL") === "PIXEL7USB", 20_000);
  },
);

test(
  "a setup that cannot make its folders is ADB_SETUP_FAILED, and leaves no adb server",
  { timeout },
  async (t) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "android-setup-")));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const state = path.join(dir, "state");
    fs.mkdirSync(state);
    const sdk = path.join(dir, "sdk", "platform-tools");
    fs.mkdirSync(sdk, { recursive: true });
    fs.writeFileSync(
      path.join(sdk, "adb"),
      launcher("fake-adb.mjs", state, { FAKE_ANDROID_ADB: pinned }),
      {
        mode: 0o755,
      },
    );
    const port = await new Promise((resolve) => {
      const probe = net.createServer();
      probe.listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address();
        probe.close(() => resolve(free));
      });
    });
    const env = {
      PATH: "/usr/bin:/bin",
      ANDROID_HOME: path.dirname(sdk),
      AGENTPIER_DEVICE_BRIDGE_HOME: path.join(dir, "own"),
      AGENTPIER_DEVICE_BRIDGE_ADB_PORT: String(port),
    };
    const home = bridgeHome(env);
    // The cache is a file: no folder can be made below it.
    fs.mkdirSync(path.dirname(home.cache), { recursive: true });
    fs.writeFileSync(home.cache, "not a folder");
    const side = await startAndroid({ home, env, config: {} });
    assert.deepEqual(side.capabilities(), {
      android: { adb: null, problem: "ADB_SETUP_FAILED" },
    });
    assert.throws(() => side.open({ kind: "exec" }, {}), {
      code: "DEVICE_BRIDGE_ADB_UNAVAILABLE",
    });
    await side.stop();
    const { serverVersion } =
      await import("../../server/features/device-bridges/client/adb-wire.js");
    assert.equal(await serverVersion(port), null);
  },
);
