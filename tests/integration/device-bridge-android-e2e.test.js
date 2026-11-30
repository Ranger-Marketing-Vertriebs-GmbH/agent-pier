import test from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { fakeNodeDist } from "../helpers/fake-node-dist.js";
import { buildDeviceBridge } from "../helpers/device-bridge-build.js";
import {
  bridgeComputer,
  pairingCommand,
  run,
} from "../helpers/device-bridge-computer.js";
import { launcher } from "../helpers/fake-android-sdk.js";
import { fakeKit, pixel } from "../helpers/fake-bridge.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { connect, issue } from "../helpers/session-mcp.js";
import { readConfig } from "../../server/features/device-bridges/client/bridge-home.js";
import { serverVersion } from "../../server/features/device-bridges/client/adb-wire.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";

// The whole way of a phone, with the built client as processes (launcher and
// bundle): pair, the phone found, the owner adds it, a session's tools on it (a
// host file installed by upload), unplugged and back with the same id, and an
// unpair that forgets it. The bridge computer is a temp folder with the fake adb as
// its adb of the pinned version; its adb server listens on a private port of this
// test, never 5037, with its own HOME.
const timeout = 180_000;
const errorOf = (result) => JSON.parse(result.content[0].text);

// The flow on an application reached at loopback, or at network host `host` over
// plain HTTP (network mode, the LAN without Tailscale).
async function phoneOverBridge(t, { host = null } = {}) {
  const distDir = await buildDeviceBridge();
  const kit = fakeKit();
  const node = (await fakeNodeDist(t)).add("26.12.1");
  const f = await applicationFixture(t, {
    deviceBridges: {
      distDir,
      node,
      kit: { manifest: kit.manifest, fetchImpl: kit.fetchImpl },
    },
    ...(host && { network: { enabled: true, bind: "0.0.0.0", hosts: [host] } }),
  });
  const place = bridgeComputer(t);
  const state = path.join(place.dir, "fake-state");
  const sdk = path.join(place.dir, "sdk");
  fs.mkdirSync(state);
  fs.mkdirSync(path.join(sdk, "platform-tools"), { recursive: true });
  fs.writeFileSync(
    path.join(sdk, "platform-tools", "adb"),
    launcher("fake-adb.mjs", state, {
      FAKE_ANDROID_ADB: androidManifest.platformTools.version,
    }),
    { mode: 0o755 },
  );
  const adbPort = await new Promise((resolve) => {
    const probe = net.createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
  const env = {
    ...place.env,
    ANDROID_HOME: sdk,
    AGENTPIER_DEVICE_BRIDGE_ADB_PORT: String(adbPort),
  };
  const phoneFile = path.join(state, `phone-${pixel.serial}.json`);
  fs.writeFileSync(phoneFile, JSON.stringify(pixel));

  const pairing = await pairingCommand(f);
  const offered = host
    ? pairing.addresses.find((entry) => entry.via === "network")
    : { command: pairing.command, url: pairing.url };
  const install = await run(
    t,
    "/bin/sh",
    ["-c", `${offered.command} --accept-android-terms`],
    env,
  ).done;
  assert.equal(install.code, 0, install.stdout + install.stderr);
  const { bridgeId, token, url } = readConfig(place.home);
  assert.equal(url, offered.url);
  assert.equal(hubOrigin(f, bridgeId), null);
  const bridge = run(t, place.home.bin, ["start"], env);
  const { hub } = f.application.deviceBridges;
  await until(() => hub.online(bridgeId), 30_000);
  assert.equal(hubOrigin(f, bridgeId), offered.url);
  assert.deepEqual(hub.connection(bridgeId).hello.capabilities.android, {
    adb: { version: androidManifest.platformTools.version, origin: "system" },
    problem: null,
  });
  await until(() => hub.route(bridgeId, "PIXEL7SERIAL") === "PIXEL7USB", 15_000);
  // Found, not offered.
  assert.deepEqual((await (await f.request("/api/devices")).json()).devices, []);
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
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const ok = async (name, args) => {
    const result = await call(name, args);
    assert.equal(result.isError, undefined, `${name} ${JSON.stringify(result.content)}`);
    return result.structuredContent;
  };
  // devices_list names a phone's kind, its computer and whether it is there.
  const computer = f.application.deviceBridges.store.get(bridgeId).name;
  assert.deepEqual((await ok("devices_list")).devices, [
    {
      id: phone.id,
      name: "Pixel",
      kind: "phone",
      platform: "android",
      computer,
      computerId: bridgeId,
      connected: true,
      state: "running",
      own: false,
      manage: false,
      held: false,
    },
  ]);
  assert.deepEqual(
    await ok("device_shell", { device: "Pixel", command: "getprop ro.product.model" }),
    {
      exitCode: 0,
      stdout: "Pixel 7\n",
      stderr: "",
      truncated: false,
    },
  );
  fs.mkdirSync(path.join(f.project, "build"), { recursive: true });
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
  // The APK crossed the link once, as a blob, and adb on the bridge installed that copy.
  assert.equal(fs.readdirSync(path.join(place.home.cache, "blobs")).length >= 1, true);
  const installs = fs
    .readFileSync(path.join(state, "adb-calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.argv.includes("install"));
  assert.equal(installs.length, 1);
  assert.ok(
    installs[0].argv.at(-1).startsWith(place.home.cache),
    installs[0].argv.at(-1),
  );
  assert.equal(installs[0].env.ANDROID_ADB_SERVER_PORT, String(adbPort));
  assert.equal((await ok("device_logs", { device: "Pixel", lines: 3 })).lines.length, 3);
  assert.equal((await ok("device_ui", { device: "Pixel" })).shown, 30);
  const shot = await call("device_screenshot", { device: "Pixel" });
  assert.deepEqual(shot.structuredContent, {
    mimeType: "image/png",
    width: 720,
    height: 1600,
  });

  // Unplugged: the phone's own words, then back with the same id.
  fs.rmSync(phoneFile);
  await until(
    () =>
      f.application.devices.device(phone.id).presence?.reason ===
      "DEVICE_PHONE_DISCONNECTED",
    10_000,
  );
  const listed = (await ok("devices_list")).devices[0];
  assert.equal(listed.connected, false);
  assert.equal(listed.reason, "DEVICE_PHONE_DISCONNECTED");
  const away = errorOf(await call("device_shell", { device: "Pixel", command: "id" }));
  assert.equal(away.code, "DEVICE_UNAVAILABLE");
  assert.match(away.error, /its computer is online but does not see the phone/);
  fs.writeFileSync(phoneFile, JSON.stringify(pixel));
  await until(() => f.application.devices.device(phone.id).state === "running", 10_000);
  assert.equal(
    (await ok("device_shell", { device: "Pixel", command: "echo back" })).stdout,
    "echo back\n",
  );
  assert.deepEqual(
    (await (await f.request("/api/devices")).json()).devices.map((device) => device.id),
    [phone.id],
  );

  // Unpaired: the bridge stops for good and its phone is forgotten.
  const removed = await f.request(`/api/devices/bridges/${bridgeId}`, {
    method: "DELETE",
  });
  assert.equal(removed.status, 204);
  const ended = await bridge.done;
  assert.equal(ended.code, 0, ended.stdout + ended.stderr);
  assert.deepEqual((await (await f.request("/api/devices")).json()).devices, []);
  assert.ok(!bridge.output().includes(token), "the token is never logged");
  // The bridge's adb server ended with it.
  assert.equal(await serverVersion(adbPort), null);
}

const hubOrigin = (f, bridgeId) =>
  f.application.deviceBridges.hub.connection(bridgeId)?.origin ?? null;

test(
  "pair, find, add and use a phone over the built client, unplug and replug it, then unpair",
  { timeout },
  async (t) => {
    await phoneOverBridge(t);
  },
);

test("the same works over the LAN in plain-HTTP network mode", { timeout }, async (t) => {
  const host = "bridge-lab.localhost";
  try {
    await dns.lookup(host);
  } catch {
    t.skip(`${host} does not resolve here`);
    return;
  }
  await phoneOverBridge(t, { host });
});
