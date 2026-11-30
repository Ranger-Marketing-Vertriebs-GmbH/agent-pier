import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { WebSocket } from "ws";
import { applicationFixture } from "../helpers/application.js";
import { fakeBridge, fakeKit } from "../helpers/fake-bridge.js";
import { IPHONE_UDID, TEAM, fakeUsbmuxd, fakeXcode } from "../helpers/fake-xcode.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { connect, issue } from "../helpers/session-mcp.js";

// A coding session works on a real iPhone plugged into a paired Mac through its own
// MCP tools (device-mcp.js over session-stdio.js), on a whole application with the
// real bridge client in this process (fake-bridge.js), the fake devicectl,
// xcodebuild and usbmuxd behind it and the fake WebDriverAgent on the "phone"
// (fake-xcode.js, fake-wda.mjs). The owner chooses the Apple team and adds the
// iPhone; the session lists it, reads and operates its screen with the iPhone's
// keys, installs a signed app from its own folder (an unsigned or a simulator build
// is refused), launches and stops it, moves files in its data container (an App
// Store app's is refused), reads what it printed and its crash reports, opens a
// URL, is refused the shell and the power key, and is told to ask the owner while
// the phone is locked. The owner's live view shows the iPhone's video and keys.
// Nothing here reaches a real phone, Xcode, usbmuxd or the network.
const timeout = 180_000;
const APP = "com.example.shop";
const STORE = "com.example.store";
const errorOf = (result) => JSON.parse(result.content[0].text);
const form = fs.readFileSync(
  new URL("../fixtures/ios/wda-source-form.json", import.meta.url),
  "utf8",
);

// Waits until the async `check` resolves true (live-hub-subscriber.js `until` takes
// a synchronous one only).
async function reached(check, ms) {
  for (const end = Date.now() + ms; !(await check());) {
    if (Date.now() > end) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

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

// An .app folder in `folder`: built for `platform`, with a profile when `signed`.
function app(folder, { name = "Shop", bundleId = APP, platform = "iPhoneOS", signed }) {
  const dir = path.join(folder, `${name}.app`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "Info.plist"),
    JSON.stringify({
      CFBundleIdentifier: bundleId,
      CFBundleName: name,
      CFBundleExecutable: name,
      CFBundleSupportedPlatforms: [platform],
    }),
  );
  fs.writeFileSync(path.join(dir, name), "binary", { mode: 0o755 });
  if (signed) fs.writeFileSync(path.join(dir, "embedded.mobileprovision"), "profile");
  return dir;
}

// The owner's live view of device `id`, recording states and picture frames.
function openStream(f, id) {
  const ws = new WebSocket(`${f.url.replace("http", "ws")}/api/devices/${id}/stream`, {
    origin: f.url,
    headers: { cookie: f.cookie },
  });
  const seen = { states: [], frames: 0 };
  ws.on("message", (data, binary) => {
    if (binary) seen.frames++;
    else {
      const message = JSON.parse(String(data));
      if (message.type === "state") seen.states.push(message.state);
    }
  });
  ws.on("open", () => ws.send(JSON.stringify({ type: "visible", visible: true })));
  return { ws, seen, last: () => seen.states.at(-1) };
}

test(
  "a session uses an iPhone of a paired Mac with its own tools, refused where the iPhone does not allow it",
  { timeout },
  async (t) => {
    const xcode = fakeXcode(t, { iphones: [{ udid: IPHONE_UDID }], teams: [TEAM] });
    await fakeUsbmuxd(t, xcode);
    xcode.iphoneApp(IPHONE_UDID, { bundleId: STORE, name: "Store", developer: false });
    const kit = fakeKit();
    const f = await applicationFixture(t, {
      deviceBridges: { kit: { manifest: kit.manifest, fetchImpl: kit.fetchImpl } },
    });
    const bridge = await fakeBridge(t, f, {
      name: "Studio",
      xcode,
      ios: { pollMs: 250, wdaPorts: await portRange(), wdaStartMs: 20_000 },
    });
    await bridge.start().online();
    t.after(() => bridge.stop());
    const { hub } = f.application.deviceBridges;
    const mac = bridge.bridgeId;
    const capability = () => hub.connection(mac)?.hello.capabilities["ios-device"];
    await until(() => hub.iphones(mac).length === 1, 15_000);
    assert.equal(capability().problem, "TEAM_NOT_SET");

    // The owner chooses the Apple team from AgentPier, then adds the iPhone.
    const team = await f.request(`/api/devices/bridges/${mac}/ios-team`, {
      method: "PUT",
      body: { team: TEAM.id },
    });
    assert.deepEqual(await team.json(), { team: TEAM });
    await until(
      () => capability()?.team?.id === TEAM.id && !capability().problem,
      15_000,
    );
    const added = await f.request(`/api/devices/bridges/${mac}/iphones`, {
      method: "POST",
      body: { udid: IPHONE_UDID, name: "Phone" },
    });
    assert.equal(added.status, 201, await added.clone().text());
    const device = await added.json();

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
    const wda = () => {
      try {
        return fs
          .readFileSync(path.join(xcode.state, "wda-log.jsonl"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    };
    const posted = (route) =>
      wda().filter((entry) => entry.method === "POST" && entry.path.endsWith(route));

    // The iPhone as the session sees it: a phone of platform ios on the Mac.
    const { devices } = await ok("devices_list");
    assert.deepEqual(devices, [
      {
        id: device.id,
        name: "Phone",
        kind: "phone",
        platform: "ios",
        computer: "Studio",
        computerId: mac,
        connected: true,
        state: "running",
        own: false,
        manage: false,
        held: false,
      },
    ]);

    // The screen through WebDriverAgent on the phone: overview, tap, typing.
    fs.writeFileSync(
      path.join(xcode.state, "wda-source.json"),
      JSON.stringify(JSON.parse(form).value),
    );
    const ui = await ok("device_ui", { device: "Phone", wait: "none" });
    assert.equal(ui.package, "Shop");
    assert.equal(ui.elements.length, 3);
    const tapped = await ok("device_tap", { device: "Phone", element: 1 });
    assert.ok(tapped.tapped);
    assert.deepEqual(await ok("device_type", { device: "Phone", text: "Grüße 👋" }), {
      typed: 8,
      via: "keys",
    });
    assert.deepEqual(posted("/wda/keys").at(-1).body, { value: ["Grüße 👋"] });
    const shot = await call("device_screenshot", { device: "Phone" });
    assert.equal(shot.content[0].type, "image");
    assert.equal(shot.content[0].mimeType, "image/png");
    // The iPhone's keys: volume yes, power never.
    await ok("device_key", { device: "Phone", key: "volume_up" });
    assert.deepEqual(posted("/wda/pressButton").at(-1).body, { name: "volumeUp" });
    const power = await refused(
      "device_key",
      { device: "Phone", key: "power" },
      "DEVICE_KEY_NOT_SUPPORTED",
    );
    assert.match(power.error, /never presses an iPhone's side button/);
    assert.equal(posted("/wda/lock").length, 0);
    await refused(
      "device_key",
      { device: "Phone", key: "back" },
      "DEVICE_KEY_NOT_SUPPORTED",
    );

    // Apps: a build signed for this iPhone installs; a simulator build or an
    // unsigned one is refused, and nothing of them lands on the phone.
    const build = path.join(f.project, "build");
    app(path.join(build, "sim"), { platform: "iPhoneSimulator", signed: true });
    app(path.join(build, "unsigned"), { signed: false });
    app(path.join(build, "device"), { signed: true });
    await refused(
      "device_install",
      { device: "Phone", path: "build/sim/Shop.app" },
      "DEVICE_APP_WRONG_PLATFORM",
    );
    await refused(
      "device_install",
      { device: "Phone", path: "build/unsigned/Shop.app" },
      "DEVICE_APP_NOT_SIGNED_FOR_DEVICE",
    );
    assert.equal(
      (xcode.phone(IPHONE_UDID).apps ?? []).some((entry) => entry.bundleId === APP),
      false,
    );
    const installed = await ok("device_install", {
      device: "Phone",
      path: "build/device/Shop.app",
    });
    assert.equal(installed.bundleId, APP);
    assert.deepEqual((await ok("device_apps", { device: "Phone" })).packages, [APP]);
    // What it prints once AgentPier launched it.
    xcode.iphone({
      udid: IPHONE_UDID,
      console: { ...xcode.phone(IPHONE_UDID).console, [APP]: "boot\n[net] GET /a\n" },
    });
    assert.deepEqual(await ok("device_app_launch", { device: "Phone", package: APP }), {
      launched: APP,
    });
    await reached(async () => {
      const read = await ok("device_logs", { device: "Phone", package: APP, tag: "net" });
      return read.lines.length === 1;
    }, 10_000);
    assert.deepEqual(
      (await ok("device_logs", { device: "Phone", package: APP, tag: "net" })).lines,
      [`${APP}: [net] GET /a`],
    );
    assert.deepEqual(await ok("device_app_stop", { device: "Phone", package: APP }), {
      stopped: APP,
    });

    // Files in the data container of the development app; never an App Store app's.
    fs.writeFileSync(path.join(f.project, "seed.json"), '{"seed":1}');
    assert.deepEqual(
      await ok("device_push", {
        device: "Phone",
        package: APP,
        path: "seed.json",
        devicePath: "Documents/seed.json",
      }),
      { pushed: "Documents/seed.json", bytes: 10 },
    );
    assert.deepEqual(
      await ok("device_pull", {
        device: "Phone",
        package: APP,
        devicePath: "Documents/seed.json",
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
      { device: "Phone", package: STORE, path: "seed.json", devicePath: "Documents/x" },
      "DEVICE_APP_CONTAINER_UNAVAILABLE",
    );

    // Crash reports from the phone, a URL, and no shell.
    xcode.crash(IPHONE_UDID, {
      path: "Shop-2026-11-30-100000.ips",
      modified: new Date().toISOString(),
      text: `${JSON.stringify({ app_name: "Shop", bundleID: APP, bug_type: "309" })}\n${JSON.stringify({ exception: { type: "EXC_CRASH" } })}`,
    });
    const crashes = await ok("device_logs", { device: "Phone", crashes: true });
    assert.equal(crashes.reports.length, 1);
    assert.equal(crashes.reports[0].bundleId, APP);
    assert.match(crashes.reports[0].text, /EXC_CRASH/);
    assert.deepEqual(
      await ok("device_open_url", { device: "Phone", url: "https://example.com/" }),
      { opened: "https://example.com/" },
    );
    const shell = await refused(
      "device_shell",
      { device: "Phone", command: "ls" },
      "DEVICE_NOT_SUPPORTED",
    );
    assert.match(shell.error, /^iOS has no shell\. Use device_logs/);
    for (const tool of ["device_reset", "device_delete"])
      await refused(tool, { device: "Phone" }, "DEVICE_NOT_SUPPORTED");

    // The owner's live view: the iPhone's video and keys, never power.
    const view = openStream(f, device.id);
    t.after(() => view.ws.terminate());
    await until(() => view.last()?.driver === "video" && view.seen.frames > 0, 20_000);
    assert.ok(view.last().keys.includes("volume_up"));
    assert.equal(view.last().keys.includes("power"), false);
    view.ws.close();

    // Locked with a passcode: nothing is tapped or typed, and the session is told
    // that only the owner can unlock it.
    // A screenshot (it reads nothing on the phone) tells when the bridge sees it.
    const lockedNow = async () => {
      const result = await call("device_screenshot", { device: "Phone" });
      return result.isError === true && errorOf(result).code === "DEVICE_LOCKED";
    };
    xcode.iphone({ udid: IPHONE_UDID, locked: true, passcode: true });
    await reached(lockedNow, 10_000);
    const before = posted("/actions").length;
    const locked = await refused(
      "device_tap",
      { device: "Phone", x: 10, y: 10 },
      "DEVICE_LOCKED",
    );
    assert.match(locked.error, /cannot enter its passcode/);
    await refused("device_type", { device: "Phone", text: "x" }, "DEVICE_LOCKED");
    await refused("device_key", { device: "Phone", key: "home" }, "DEVICE_LOCKED");
    assert.equal(posted("/actions").length, before);
    // Unlocked by the owner: the next call works without a restart.
    xcode.iphone({ udid: IPHONE_UDID, locked: false });
    await reached(
      async () => !(await call("device_screenshot", { device: "Phone" })).isError,
      10_000,
    );
    await ok("device_tap", { device: "Phone", x: 10, y: 10 });
  },
);
