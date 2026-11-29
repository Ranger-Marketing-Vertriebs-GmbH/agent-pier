import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { bridgeApp, pixel } from "../helpers/fake-bridge.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { connect, issue } from "../helpers/session-mcp.js";

// The phones of a device bridge as devices (devices/bridge-source.js, the owner's
// POST /api/devices/bridges/:id/phones), used through a coding session's tools
// with the real client in this process and the fake adb behind it. The emulator
// SDK is not installed: the phone kit brings scrcpy's server.
const timeout = 120_000;
const errorOf = (result) => JSON.parse(result.content[0].text);

async function session(t, a, deviceId) {
  const issued = await issue(a.f);
  const saved = await a.f.request(`/api/sessions/${issued.session.id}/devices`, {
    method: "PUT",
    body: { devices: [{ deviceId, manage: true }], create: false },
  });
  assert.equal(saved.status, 200, await saved.clone().text());
  const client = await connect(t, a.f, issued);
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const ok = async (name, args) => {
    const result = await call(name, args);
    assert.equal(result.isError, undefined, `${name} ${JSON.stringify(result.content)}`);
    return result.structuredContent;
  };
  return { issued, client, call, ok, saved: await saved.json() };
}

test(
  "a found phone is not a device until the owner adds it; then it runs as a phone of its bridge",
  { timeout },
  async (t) => {
    const a = await bridgeApp(t, {
      phones: [pixel, { serial: "R58UNAUTH", state: "unauthorized", transport: "usb" }],
    });
    const listed = async () => (await (await a.f.request("/api/devices")).json()).devices;
    assert.deepEqual(await listed(), []);
    assert.deepEqual(
      a.found().map((phone) => [phone.identity, phone.state, phone.deviceId]),
      [
        ["PIXEL7SERIAL", "device", null],
        ["serial:R58UNAUTH", "unauthorized", null],
      ],
    );
    // An unauthorized phone cannot be asked who it is, and is not added.
    const unauthorized = await a.add({ identity: "serial:R58UNAUTH" });
    assert.deepEqual(
      [unauthorized.status, unauthorized.body.code],
      [404, "DEVICE_BRIDGE_PHONE_NOT_FOUND"],
    );
    const missing = await a.add({ identity: "NOPE" });
    assert.equal(missing.status, 404);
    // A phone without a serial number of its own is found, but cannot be added.
    a.bridge.phone("NOSERIAL01", { state: "device", transport: "usb", model: "Cheap" });
    await until(() => a.found().some((phone) => phone.state === "unidentified"), 10_000);
    const unidentified = await a.add({ identity: "serial:NOSERIAL01" });
    assert.deepEqual(
      [unidentified.status, unidentified.body.code],
      [409, "DEVICE_BRIDGE_PHONE_UNIDENTIFIED"],
    );

    const added = await a.add({ identity: "PIXEL7SERIAL", name: "Ann's Pixel" });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.deepEqual(
      (({ name, kind, platform, place, state, presence, image }) => ({
        name,
        kind,
        platform,
        place,
        state,
        presence,
        image,
      }))(added.body),
      {
        name: "Ann's Pixel",
        kind: "phone",
        platform: "android",
        place: { kind: "bridge", id: a.bridge.bridgeId, name: "Desk Mac" },
        state: "running",
        presence: { online: true, reason: null },
        image: null,
      },
    );
    assert.equal((await listed())[0].id, added.body.id);
    assert.equal(a.found()[0].deviceId, added.body.id);
    const twice = await a.add({ identity: "PIXEL7SERIAL", name: "Again" });
    assert.deepEqual([twice.status, twice.body.code], [409, "DEVICE_BRIDGE_PHONE_ADDED"]);
    const [row] = a.f.application.audit.list({ action: "device.added" }).events;
    assert.deepEqual([row.resourceId, row.source], [added.body.id, "user"]);
    // A bridge that does not exist.
    const unknown = await a.f.request("/api/devices/bridges/b-000000000000/phones", {
      method: "POST",
      body: { identity: "PIXEL7SERIAL" },
    });
    assert.equal(unknown.status, 404);
  },
);

test(
  "a coding session uses the added phone with the device tools",
  { timeout },
  async (t) => {
    const a = await bridgeApp(t);
    const { body: phone } = await a.add({ identity: "PIXEL7SERIAL", name: "Pixel" });
    const s = await session(t, a, phone.id);
    // The grant of a phone is for use only, whatever the form asked.
    assert.equal(s.saved.devices[0].manage, false);
    const { devices } = await s.ok("devices_list");
    assert.deepEqual(
      devices.map((device) => [device.name, device.state]),
      [["Pixel", "running"]],
    );
    const refused = errorOf(await s.call("device_reset", { device: "Pixel" }));
    assert.ok(
      ["DEVICE_NOT_SUPPORTED", "DEVICE_FORBIDDEN"].includes(refused.code),
      refused.code,
    );

    const shown = await s.ok("device_ui", { device: "Pixel" });
    assert.equal(shown.shown, 30);
    // The overview helper was pushed as a blob and answered; uiautomator was not asked.
    const overview = a.bridge.calls().map((call) => call.argv.join(" "));
    assert.ok(overview.some((line) => line.includes("dev.agentpier.overview.Overview")));
    assert.ok(!overview.some((line) => line.includes("uiautomator")));
    assert.deepEqual(await s.ok("device_tap", { device: "Pixel", element: 2 }), {
      tapped: { x: 352, y: 120 },
    });
    const unicode = "Grüße 👋";
    assert.deepEqual(await s.ok("device_type", { device: "Pixel", text: unicode }), {
      typed: unicode.length,
      via: "clipboard",
      clipboard: "restored",
    });
    assert.equal(a.bridge.device("PIXEL7SERIAL").typed, unicode);
    // scrcpy's server came from the phone kit, fetched once.
    assert.equal(a.kit.requests.length, 1);
    assert.equal(a.f.application.deviceBridges.kit.status().state, "ready");

    const project = a.f.project;
    fs.mkdirSync(path.join(project, "build"), { recursive: true });
    fs.writeFileSync(
      path.join(project, "build", "shop.apk"),
      "fake-apk:com.example.shop\n",
    );
    assert.deepEqual(
      await s.ok("device_install", { device: "Pixel", path: "build/shop.apk" }),
      {
        installed: "build/shop.apk",
        bytes: 26,
      },
    );
    assert.deepEqual((await s.ok("device_apps", { device: "Pixel" })).packages, [
      "com.example.shop",
    ]);
    const files = path.join(
      a.bridge.state,
      "files-phone-PIXEL7SERIAL",
      "sdcard",
      "Download",
    );
    fs.mkdirSync(files, { recursive: true });
    fs.writeFileSync(path.join(files, "report.txt"), "from the phone");
    assert.deepEqual(
      await s.ok("device_pull", {
        device: "Pixel",
        devicePath: "/sdcard/Download/report.txt",
        path: "build/report.txt",
      }),
      { pulled: "build/report.txt", bytes: 14 },
    );
    assert.equal(
      fs.readFileSync(path.join(project, "build", "report.txt"), "utf8"),
      "from the phone",
    );
    const logs = await s.ok("device_logs", { device: "Pixel", priority: "W", lines: 2 });
    assert.equal(logs.lines.length, 2);
    const model = await s.ok("device_shell", {
      device: "Pixel",
      command: "getprop ro.product.model",
    });
    assert.deepEqual(model, {
      exitCode: 0,
      stdout: "Pixel 7\n",
      stderr: "",
      truncated: false,
    });
    const shot = await s.call("device_screenshot", { device: "Pixel" });
    assert.equal(shot.isError, undefined);
    assert.deepEqual(shot.structuredContent, {
      mimeType: "image/png",
      width: 720,
      height: 1600,
    });
    // No first-boot provisioning on a phone: no setting written, no Chrome flags file.
    const device = a.bridge.device("PIXEL7SERIAL");
    assert.deepEqual(device.settings, {});
    const calls = a.bridge.calls().map((call) => call.argv.join(" "));
    assert.ok(
      !calls.some((line) => /chrome-command-line|settings put/.test(line)),
      calls.join("\n"),
    );
    // Nothing on the bridge ran outside its allowlist or on port 5037.
    for (const call of a.bridge.calls())
      assert.notEqual(call.env.ANDROID_ADB_SERVER_PORT, "5037");
  },
);

test(
  "forgetting a phone removes the record and its grants, and the phone is found again",
  { timeout },
  async (t) => {
    const a = await bridgeApp(t);
    const { body: phone } = await a.add({ identity: "PIXEL7SERIAL", name: "Pixel" });
    const s = await session(t, a, phone.id);
    assert.equal((await s.ok("devices_list")).devices.length, 1);
    const removed = await a.f.request(`/api/devices/${phone.id}`, { method: "DELETE" });
    assert.equal(removed.status, 204);
    assert.deepEqual((await (await a.f.request("/api/devices")).json()).devices, []);
    assert.equal(
      a.f.application.sessionDeviceGrants.grantsOf(s.issued.session.id).length,
      0,
    );
    await until(() => a.found()[0]?.deviceId === null, 3000);
    assert.equal(a.found()[0].identity, "PIXEL7SERIAL");
    const [row] = a.f.application.audit.list({ action: "device.forgotten" }).events;
    assert.equal(row.resourceId, phone.id);
    // Added again, it is a new device named after its model; a name another device
    // has gets a number.
    a.f.application.devices.store.addPhone({
      name: "Pixel 7",
      bridgeId: "b-0000000000ff",
      identity: "OTHER",
    });
    const again = await a.add({ identity: "PIXEL7SERIAL" });
    assert.equal(again.status, 201);
    assert.notEqual(again.body.id, phone.id);
    assert.equal(again.body.name, "Pixel 7 2");
  },
);

test(
  "a locked phone refuses taps, swipes and text with DEVICE_LOCKED, takes a key, and the owner's own input",
  { timeout },
  async (t) => {
    const a = await bridgeApp(t, { phones: [{ ...pixel, locked: true }] });
    const { body: phone } = await a.add({ identity: "PIXEL7SERIAL", name: "Pixel" });
    const s = await session(t, a, phone.id);
    const events = () => a.bridge.device("PIXEL7SERIAL")?.events ?? [];
    for (const [name, args] of [
      ["device_tap", { device: "Pixel", x: 10, y: 20 }],
      ["device_swipe", { device: "Pixel", x1: 1, y1: 2, x2: 3, y2: 4 }],
      ["device_type", { device: "Pixel", text: "hello" }],
    ]) {
      const result = await s.call(name, args);
      assert.equal(result.isError, true, name);
      const error = errorOf(result);
      assert.equal(error.code, "DEVICE_LOCKED", name);
      assert.match(error.error, /the phone is locked/);
    }
    assert.deepEqual(events(), []);
    assert.equal(a.bridge.device("PIXEL7SERIAL")?.typed ?? "", "");
    // A key may wake it.
    await s.ok("device_key", { device: "Pixel", key: "power" });
    assert.deepEqual(events(), ["keyevent KEYCODE_POWER"]);
    // The owner's takeover is not refused on a locked phone.
    const live = a.f.application.deviceLiveView;
    const view = live.subscribe(
      phone.id,
      { state() {}, frame() {}, video: () => true, drained: () => true, end() {} },
      { holder: "owner-login" },
    );
    t.after(() => view.close());
    view.visible(true);
    view.take();
    await view.input({ type: "tap", x: 5, y: 6 });
    assert.deepEqual(events(), ["keyevent KEYCODE_POWER", "tap 5 6"]);
    view.handBack();
    // Unlocked, the session's tap goes through (the owner's input made the answer stale).
    a.bridge.phone("PIXEL7USB", { ...pixel, locked: false });
    assert.deepEqual(await s.ok("device_tap", { device: "Pixel", x: 7, y: 8 }), {
      tapped: { x: 7, y: 8 },
    });
    assert.deepEqual(events().at(-1), "tap 7 8");
  },
);

test(
  "a swipe opens a lock screen that needs no more, and an app over the lock screen takes taps",
  { timeout },
  async (t) => {
    const a = await bridgeApp(t, { phones: [{ ...pixel, locked: "swipe-locked" }] });
    const { body: phone } = await a.add({ identity: "PIXEL7SERIAL", name: "Pixel" });
    const s = await session(t, a, phone.id);
    const events = () => a.bridge.device("PIXEL7SERIAL")?.events ?? [];
    assert.equal(
      errorOf(await s.call("device_tap", { device: "Pixel", x: 1, y: 1 })).code,
      "DEVICE_LOCKED",
    );
    await s.ok("device_swipe", { device: "Pixel", x1: 360, y1: 1400, x2: 360, y2: 300 });
    assert.deepEqual(events(), ["swipe 360 1400 360 300 300"]);
    // The camera over the lock screen: taps reach it.
    a.bridge.phone("PIXEL7USB", { ...pixel, locked: "occluded" });
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await s.ok("device_tap", { device: "Pixel", x: 5, y: 5 });
    assert.deepEqual(events().at(-1), "tap 5 5");
  },
);
