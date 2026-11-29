import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { buildDeviceBridge } from "../helpers/device-bridge-build.js";
import { pairingCommand, run } from "../helpers/device-bridge-computer.js";
import { launcher } from "../helpers/fake-android-sdk.js";
import { fakeKit, pixel } from "../helpers/fake-bridge.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { connect, issue } from "../helpers/session-mcp.js";
import {
  bridgeHome,
  readConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";

// A bridge in the real home layout (no AGENTPIER_DEVICE_BRIDGE_HOME: config in
// ~/.config, cache in ~/.cache, files in ~/.local/share) under a temp HOME, the
// bundle started directly. Autostart is never asked: in this layout its label is
// the computer's real LaunchAgent, so the test pairs with --no-autostart, stops the
// bridge with SIGTERM and never unpairs. A fresh cache: the first push, then an
// install, must upload and work.
const timeout = 180_000;
// The Node.js the bridge runs on: this one, or AGENTPIER_TEST_BRIDGE_NODE (a
// bridge's own pinned Node is 26.12.1, whose streams differ from Node 24's).
const node = process.env.AGENTPIER_TEST_BRIDGE_NODE || process.execPath;

test(
  "in the real home layout the first push and the first install of a fresh cache work",
  { timeout },
  async (t) => {
    const distDir = await buildDeviceBridge();
    const kit = fakeKit();
    const f = await applicationFixture(t, {
      deviceBridges: {
        distDir,
        kit: { manifest: kit.manifest, fetchImpl: kit.fetchImpl },
      },
    });
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "bridge-real-home-")),
    );
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const state = path.join(dir, "fake-state");
    const sdk = path.join(dir, "sdk", "platform-tools");
    fs.mkdirSync(state);
    fs.mkdirSync(sdk, { recursive: true });
    fs.writeFileSync(
      path.join(sdk, "adb"),
      launcher("fake-adb.mjs", state, {
        FAKE_ANDROID_ADB: androidManifest.platformTools.version,
      }),
      { mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(state, `phone-${pixel.serial}.json`),
      JSON.stringify(pixel),
    );
    const adbPort = await new Promise((resolve) => {
      const probe = net.createServer();
      probe.listen(0, "127.0.0.1", () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
      });
    });
    const env = {
      HOME: dir,
      PATH: [path.dirname(node), "/usr/bin", "/bin"].join(":"),
      ANDROID_HOME: path.dirname(sdk),
      AGENTPIER_DEVICE_BRIDGE_ADB_PORT: String(adbPort),
      // Never this Mac's own simulators (client/ios/ios.js).
      AGENTPIER_DEVICE_BRIDGE_IOS: "off",
    };
    const home = bridgeHome(env, { platform: process.platform });
    assert.equal(home.overridden, false);
    fs.mkdirSync(home.install, { recursive: true });
    const bundle = path.join(home.install, "agentpier-device-bridge.mjs");
    fs.copyFileSync(path.join(distDir, "agentpier-device-bridge.mjs"), bundle);

    const { code } = await pairingCommand(f);
    const paired = await run(
      t,
      process.execPath,
      [bundle, "pair", code, "--url", f.url, "--no-autostart", "--accept-android-terms"],
      env,
    ).done;
    assert.equal(paired.code, 0, paired.stdout + paired.stderr);
    const { bridgeId } = readConfig(home);
    const bridge = run(t, node, [bundle, "start"], env);
    const { hub } = f.application.deviceBridges;
    await until(() => hub.route(bridgeId, "PIXEL7SERIAL") === "PIXEL7USB", 30_000);
    const added = await f.request(`/api/devices/bridges/${bridgeId}/phones`, {
      method: "POST",
      body: { identity: "PIXEL7SERIAL", name: "Pixel" },
    });
    assert.equal(added.status, 201);
    const phone = await added.json();
    const issued = await issue(f);
    const granted = await f.request(`/api/sessions/${issued.session.id}/devices`, {
      method: "PUT",
      body: { devices: [{ deviceId: phone.id, manage: false }], create: false },
    });
    assert.equal(granted.status, 200);
    const client = await connect(t, f, issued);
    const ok = async (name, args) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(
        result.isError,
        undefined,
        `${name} ${JSON.stringify(result.content)}\n${bridge.output()}`,
      );
      return result.structuredContent;
    };
    fs.mkdirSync(path.join(f.project, "build"), { recursive: true });
    fs.writeFileSync(
      path.join(f.project, "notes.txt"),
      "thirty-five bytes of a small note.\n",
    );
    fs.mkdirSync(path.join(state, "files-phone-PIXEL7SERIAL", "sdcard", "Download"), {
      recursive: true,
    });
    assert.deepEqual(
      await ok("device_push", {
        device: "Pixel",
        path: "notes.txt",
        devicePath: "/sdcard/Download/notes.txt",
      }),
      { pushed: "/sdcard/Download/notes.txt", bytes: 35 },
    );
    fs.writeFileSync(
      path.join(f.project, "build", "shop.apk"),
      "fake-apk:com.example.shop\n",
    );
    assert.deepEqual(
      await ok("device_install", { device: "Pixel", path: "build/shop.apk" }),
      {
        installed: "build/shop.apk",
        bytes: 26,
      },
    );
    assert.ok(fs.readdirSync(path.join(home.cache, "blobs")).length >= 2);
    bridge.child.kill("SIGTERM");
    assert.equal((await bridge.done).code, 0, bridge.output());
  },
);
