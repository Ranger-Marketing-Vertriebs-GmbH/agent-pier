import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {
  readConfig,
  writeConfig,
} from "../../server/features/device-bridges/client/bridge-home.js";
import { applicationFixture } from "../helpers/application.js";
import { fakeBridge, fakeKit } from "../helpers/fake-bridge.js";
import { fakeWdaRunner, fakeXcode, releaseFetch } from "../helpers/fake-xcode.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { connect, issue } from "../helpers/session-mcp.js";

// A coding session works on an iOS Simulator of a paired Mac through its own MCP
// tools (device-mcp.js over session-stdio.js), on a whole application with the real
// bridge client in this process (fake-bridge.js) and the fake Xcode and
// WebDriverAgent behind it (fake-xcode.js). It lists the simulator, reads and
// operates its screen, installs an app from its own folder (refused while the owner
// turned apps off on that Mac), copies files in and out of the app's container, reads
// logs and crashes, opens a URL, lists, launches and stops apps, and is refused the
// shell. Nothing here reaches a real simulator, the default set or the network.
const timeout = 120_000;
const UDID = "5A1E0000-0000-4000-8000-0000000000D1";
const errorOf = (result) => JSON.parse(result.content[0].text);
const form = fs.readFileSync(
  new URL("../fixtures/ios/wda-source-form.json", import.meta.url),
  "utf8",
);

async function portRange(size = 8) {
  const free = (port) =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    });
  for (let attempt = 0; attempt < 50; attempt++) {
    const first = 20000 + 2 * Math.floor(Math.random() * 10000);
    const all = await Promise.all(
      Array.from({ length: size }, (_, i) => free(first + i)),
    );
    if (all.every(Boolean)) return [first, first + size - 1];
  }
  throw new Error("no free ports");
}

test(
  "a session lists the simulator, operates its screen, installs from its folder, moves files in a container, reads logs and crashes, and is refused the shell",
  { timeout },
  async (t) => {
    const xcode = fakeXcode(t, { simulators: [{ name: "Owner's iPhone", udid: UDID }] });
    const runner = await fakeWdaRunner();
    const host = releaseFetch(new Map([[runner.runner.url, runner.bytes]]));
    const kit = fakeKit();
    const f = await applicationFixture(t, {
      deviceBridges: { kit: { manifest: kit.manifest, fetchImpl: kit.fetchImpl } },
    });
    const bridge = await fakeBridge(t, f, {
      name: "Studio",
      xcode,
      ios: {
        pollMs: 250,
        manifest: runner.manifest,
        fetch: host.fetch,
        arch: "arm64",
        wdaPorts: await portRange(),
      },
    });
    await bridge.start().online();
    const { hub } = f.application.deviceBridges;
    const mac = bridge.bridgeId;
    await until(() => hub.listed(mac) && hub.simulators(mac).length === 1, 10_000);
    const added = await f.request(`/api/devices/bridges/${mac}/simulators`, {
      method: "POST",
      body: { udid: UDID, name: "iPhone" },
    });
    assert.equal(added.status, 201);
    const device = await added.json();
    await until(
      () =>
        hub.connection(mac)?.hello.capabilities["ios-simulator"].wda.state === "ready",
      10_000,
    );

    const issued = await issue(f);
    const granted = await f.request(`/api/sessions/${issued.session.id}/devices`, {
      method: "PUT",
      body: { devices: [{ deviceId: device.id, manage: false }], create: false },
    });
    assert.equal(granted.status, 200);
    const client = await connect(t, f, issued);
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    const ok = async (name, args) => {
      const result = await call(name, args);
      assert.equal(
        result.isError,
        undefined,
        `${name} ${JSON.stringify(result.content)}`,
      );
      return result.structuredContent;
    };
    const refused = async (name, args, code) => {
      const result = await call(name, args);
      assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
      const error = errorOf(result);
      assert.equal(error.code, code, error.error);
      return error;
    };
    const wda = () =>
      fs
        .readFileSync(path.join(xcode.state, "wda-log.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));

    // The simulator as the session sees it.
    const { devices } = await ok("devices_list");
    assert.deepEqual(devices, [
      {
        id: device.id,
        name: "iPhone",
        kind: "simulator",
        platform: "ios",
        computer: "Studio",
        computerId: mac,
        connected: true,
        owned: false,
        state: "stopped",
        own: false,
        manage: false,
        held: false,
      },
    ]);
    await ok("device_start", { device: "iPhone" });
    assert.equal(xcode.device(UDID).state, "Booted");

    // The screen: overview, a tap by element number, typing, a screenshot.
    fs.writeFileSync(
      path.join(xcode.state, "wda-source.json"),
      JSON.stringify(JSON.parse(form).value),
    );
    const ui = await ok("device_ui", { device: "iPhone", wait: "none" });
    assert.equal(ui.package, "Shop");
    assert.deepEqual(ui.elements, [
      '1 TextField desc="email" hint="Email" [60,600][1146,732] editable',
      '2 SecureTextField desc="password" hint="Password" [60,780][1146,912] editable password',
      '3 Button "Sign in" desc="signIn" [60,990][1146,1140] clickable',
    ]);
    assert.deepEqual(await ok("device_tap", { device: "iPhone", element: 1 }), {
      tapped: { x: 603, y: 666 },
    });
    assert.deepEqual(await ok("device_type", { device: "iPhone", text: "Grüße 👋" }), {
      typed: 8,
      via: "keys",
    });
    const tap = wda().find((entry) => entry.path.endsWith("/actions"));
    // Pixels at scale 3 are points at WebDriverAgent.
    assert.deepEqual(tap.body.actions[0].actions[0], {
      type: "pointerMove",
      duration: 0,
      x: 201,
      y: 222,
    });
    assert.deepEqual(wda().find((entry) => entry.path.endsWith("/wda/keys")).body, {
      value: ["Grüße 👋"],
    });
    const shot = await call("device_screenshot", { device: "iPhone" });
    assert.equal(shot.content[0].type, "image");
    assert.equal(shot.content[0].mimeType, "image/png");
    await refused(
      "device_key",
      { device: "iPhone", key: "back" },
      "DEVICE_KEY_NOT_SUPPORTED",
    );

    // An app of the session's folder: refused while the owner has not allowed apps
    // on that Mac, installed once they have.
    const app = path.join(f.project, "build", "Shop.app");
    fs.mkdirSync(app, { recursive: true });
    fs.writeFileSync(
      path.join(app, "Info.plist"),
      JSON.stringify({
        CFBundleIdentifier: "com.example.shop",
        CFBundleName: "Shop",
        CFBundleExecutable: "Shop",
        CFBundleSupportedPlatforms: ["iPhoneSimulator"],
      }),
    );
    fs.writeFileSync(path.join(app, "Shop"), "binary", { mode: 0o755 });
    // Simulator apps are on by default; the owner turns them off on the Mac.
    assert.equal(hub.connection(mac)?.hello.capabilities["ios-simulator"].apps, true);
    writeConfig(bridge.home, { ...readConfig(bridge.home), simulatorApps: false });
    await until(
      () => hub.connection(mac)?.hello.capabilities["ios-simulator"].apps === false,
      10_000,
    );
    const off = await refused(
      "device_install",
      { device: "iPhone", path: "build/Shop.app" },
      "DEVICE_BRIDGE_SIMULATOR_APPS_OFF",
    );
    assert.match(off.error, /turned off putting apps or files/);
    assert.equal(xcode.apps(UDID)["com.example.shop"], undefined);
    writeConfig(bridge.home, { ...readConfig(bridge.home), simulatorApps: true });
    // The Mac says so within a poll.
    await until(
      () => hub.connection(mac)?.hello.capabilities["ios-simulator"].apps === true,
      10_000,
    );
    assert.deepEqual(
      await ok("device_install", { device: "iPhone", path: "build/Shop.app" }),
      {
        installed: "build/Shop.app",
        bundleId: "com.example.shop",
        bytes: Buffer.byteLength(fs.readFileSync(path.join(app, "Info.plist"))) + 6,
      },
    );
    assert.ok(xcode.apps(UDID)["com.example.shop"]);

    // Files in and out of the app's data container.
    fs.writeFileSync(path.join(f.project, "seed.json"), '{"seed":1}');
    assert.deepEqual(
      await ok("device_push", {
        device: "iPhone",
        package: "com.example.shop",
        path: "seed.json",
        devicePath: "Documents/seed.json",
      }),
      { pushed: "Documents/seed.json", bytes: 10 },
    );
    assert.deepEqual(
      await ok("device_pull", {
        device: "iPhone",
        package: "com.example.shop",
        devicePath: "/Documents/seed.json",
        path: "copy.json",
      }),
      { pulled: "copy.json", bytes: 10 },
    );
    assert.equal(
      fs.readFileSync(path.join(f.project, "copy.json"), "utf8"),
      '{"seed":1}',
    );
    await refused(
      "device_push",
      { device: "iPhone", path: "seed.json", devicePath: "Documents/x" },
      "DEVICE_INPUT_INVALID",
    );
    await refused(
      "device_pull",
      {
        device: "iPhone",
        package: "com.example.shop",
        devicePath: "Documents/none",
        path: "n",
      },
      "DEVICE_FILE_NOT_FOUND",
    );

    // Apps, launch and stop, a URL.
    assert.deepEqual(await ok("device_apps", { device: "iPhone" }), {
      packages: ["com.example.shop"],
      total: 1,
      truncated: false,
    });
    assert.deepEqual(
      await ok("device_app_launch", { device: "iPhone", package: "com.example.shop" }),
      { launched: "com.example.shop" },
    );
    assert.ok(xcode.apps(UDID)["com.example.shop"].running);
    await ok("device_app_stop", { device: "iPhone", package: "com.example.shop" });
    assert.equal(xcode.apps(UDID)["com.example.shop"].running, null);
    await ok("device_open_url", { device: "iPhone", url: "https://example.com/" });
    assert.deepEqual(xcode.urls(UDID), ["https://example.com/"]);

    // Logs with a filter, and crashes.
    xcode.logs(
      UDID,
      "Timestamp               Ty Process[PID:TID]\n2026-11-30 10:00:00.000 E  Shop[1:2] boom\n",
    );
    assert.deepEqual(
      await ok("device_logs", {
        device: "iPhone",
        package: "com.example.shop",
        priority: "E",
      }),
      { lines: ["2026-11-30 10:00:00.000 E  Shop[1:2] boom"], truncated: false },
    );
    const spawned = xcode
      .simctlCalls()
      .filter((argv) => argv[0] === "spawn")
      .at(-1);
    assert.equal(
      spawned[spawned.indexOf("--predicate") + 1],
      'process == "Shop" AND (messageType == error OR messageType == fault)',
    );
    const header = { app_name: "Shop", bundleID: "com.example.shop" };
    const body = {
      procPath: `/Users/me/Library/Developer/CoreSimulator/Devices/${UDID}/data/Containers/Bundle/Application/X/Shop.app/Shop`,
      exception: { type: "EXC_CRASH" },
    };
    fs.writeFileSync(
      path.join(xcode.diagnostics, "Shop-2026-11-30-100000.ips"),
      `${JSON.stringify(header)}\n${JSON.stringify(body)}`,
    );
    const crashes = await ok("device_logs", { device: "iPhone", crashes: true });
    assert.equal(crashes.reports.length, 1);
    assert.equal(crashes.reports[0].bundleId, "com.example.shop");
    assert.equal(crashes.reports[0].name, "Shop-2026-11-30-100000.ips");
    assert.match(crashes.reports[0].text, /EXC_CRASH/);

    // No shell on iOS, and it says what to use.
    const shell = await refused(
      "device_shell",
      { device: "iPhone", command: "ls" },
      "DEVICE_NOT_SUPPORTED",
    );
    assert.match(shell.error, /^iOS has no shell\. Use device_logs/);

    // The Mac goes away: the sentence names the simulator.
    await bridge.stop();
    await until(() => !hub.online(mac), 10_000);
    const away = await refused("device_apps", { device: "iPhone" }, "DEVICE_UNAVAILABLE");
    assert.match(away.error, /^This simulator is not reachable: the Mac it runs on/);
  },
);
