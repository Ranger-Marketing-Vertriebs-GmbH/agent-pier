import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { fakeNodeDist } from "../helpers/fake-node-dist.js";
import { buildDeviceBridge } from "../helpers/device-bridge-build.js";
import {
  bridgeComputer,
  pairingCommand,
  run,
} from "../helpers/device-bridge-computer.js";
import { fakeKit } from "../helpers/fake-bridge.js";
import { WDA_BUNDLE, fakeXcode } from "../helpers/fake-xcode.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { issue } from "../helpers/session-mcp.js";
import { readConfig } from "../../server/features/device-bridges/client/bridge-home.js";
import { iosManifest } from "../../server/features/devices/ios-manifest.js";

// The whole way of an iOS Simulator, with the built client as processes (launcher
// and bundle) on a Mac whose Xcode is the fake one (fake-xcode.js: simctl on a
// simulator set of the test's own, the fake WebDriverAgent): pair, a simulator
// found, the owner adds it, a session with a create grant creates one, start and
// stop, a change made in Simulator.app, the Mac offline and back with the same id,
// and an unpair that forgets the records but leaves every simulator on the Mac.
//
// The built client finds Xcode only where it runs on macOS (it reads its own
// platform), so the test runs there; the same flow runs everywhere with the
// client in the test's process (device-bridge-simulators.test.js). Nothing
// reaches a real simulator, the default set or the network: WebDriverAgent's
// runner is put into the bridge's cache as a fetched one would be.
const timeout = 240_000;
const OWNER_UDID = "5A1E0000-0000-4000-8000-0000000000B2";
const owner = { kind: "owner" };

// The pinned runner as a finished download in `cache` (client/ios/wda-setup.js),
// for either architecture of this Mac: an Info.plist the fake plutil reads.
function seedRunner(cache) {
  const { version, app, runners } = iosManifest.wda;
  for (const [arch, runner] of Object.entries(runners)) {
    const folder = path.join(cache, "wda", `${version}-${arch}`);
    fs.mkdirSync(path.join(folder, app), { recursive: true });
    fs.writeFileSync(
      path.join(folder, app, "Info.plist"),
      JSON.stringify({
        CFBundleIdentifier: WDA_BUNDLE,
        CFBundleName: "WebDriverAgentRunner-Runner",
        CFBundleExecutable: "WebDriverAgentRunner-Runner",
        CFBundleSupportedPlatforms: ["iPhoneSimulator"],
      }),
    );
    fs.writeFileSync(path.join(folder, app, "WebDriverAgentRunner-Runner"), "fake", {
      mode: 0o755,
    });
    fs.writeFileSync(
      path.join(folder, "ready.json"),
      JSON.stringify({ version, sha256: runner.sha256 }),
    );
  }
}

test(
  "pair a Mac, add a found simulator, create one with a session's grant, follow outside changes and an offline Mac, then unpair",
  {
    timeout,
    skip: process.platform !== "darwin" && "the built client finds Xcode on macOS only",
  },
  async (t) => {
    const distDir = await buildDeviceBridge();
    const kit = fakeKit();
    const node = (await fakeNodeDist(t)).add("26.12.1");
    const f = await applicationFixture(t, {
      deviceBridges: {
        distDir,
        node,
        kit: { manifest: kit.manifest, fetchImpl: kit.fetchImpl },
      },
    });
    const xcode = fakeXcode(t, {
      simulators: [{ name: "Owner's iPhone", udid: OWNER_UDID }],
    });
    const place = bridgeComputer(t, { ...xcode.env, AGENTPIER_DEVICE_BRIDGE_IOS: "on" });
    const pairing = await pairingCommand(f);
    const install = await run(t, "/bin/sh", ["-c", pairing.command], place.env).done;
    assert.equal(install.code, 0, install.stdout + install.stderr);
    const { bridgeId, token } = readConfig(place.home);
    seedRunner(place.home.cache);
    let bridge = run(t, place.home.bin, ["start"], place.env);
    const { hub } = f.application.deviceBridges;
    const devices = f.application.devices;
    await until(() => hub.online(bridgeId), 30_000);
    const ios = () => hub.connection(bridgeId)?.hello.capabilities["ios-simulator"];
    assert.deepEqual(ios().xcode, { version: "26.6", build: "17F113" });
    assert.equal(ios().problem, null);
    await until(() => hub.simulators(bridgeId).length === 1, 15_000);

    // Found, not offered; the owner adds it for use only.
    assert.deepEqual((await (await f.request("/api/devices")).json()).devices, []);
    const added = await f.request(`/api/devices/bridges/${bridgeId}/simulators`, {
      method: "POST",
      body: { udid: OWNER_UDID, name: "Owner's iPhone" },
    });
    assert.equal(added.status, 201);
    const found = await added.json();
    assert.equal(found.owned, false);
    assert.equal(found.platform, "ios");
    await until(() => ios().wda.state === "ready", 15_000);

    // A session the owner lets create devices creates a simulator of its own.
    const issued = await issue(f);
    const granted = await f.request(`/api/sessions/${issued.session.id}/devices`, {
      method: "PUT",
      body: { devices: [{ deviceId: found.id, manage: false }], create: true },
    });
    assert.equal(granted.status, 200);
    const session = { kind: "session", id: issued.session.id, name: "Shop" };
    const created = await devices.create({
      name: "Session phone",
      creator: session,
      source: "simulator",
      options: devices.sources.simulator.placement(bridgeId),
    });
    assert.equal(created.owned, true);
    assert.deepEqual(created.presence, { online: true, reason: null });
    const createdUdid = devices.store.get(created.id).bridge.identity;
    assert.equal(xcode.device(createdUdid).name, "Session phone");
    assert.deepEqual(devices.permission(session, created.id), {
      use: true,
      manage: true,
    });

    // Start and stop, and the screen's driver on the booted simulator.
    await devices.startDevice(created.id, { caller: session });
    assert.equal(xcode.device(createdUdid).state, "Booted");
    const screen = await devices.call(created.id, ({ ios: op }) => op("ui.screen"), {
      caller: session,
    });
    assert.ok(screen.width > 0 && screen.scale > 0, JSON.stringify(screen));
    await devices.stopDevice(created.id, { caller: session });
    assert.equal(xcode.device(createdUdid).state, "Shutdown");
    assert.equal(devices.device(created.id).state, "stopped");

    // The owner boots their own simulator in Simulator.app.
    xcode.setState(OWNER_UDID, "Booted");
    await until(() => devices.device(found.id).state === "running", 15_000);
    xcode.setState(OWNER_UDID, "Shutdown");
    await until(() => devices.device(found.id).state === "stopped", 15_000);

    // The Mac goes offline (its bridge stops) and comes back with the same ids.
    bridge.child.kill("SIGTERM");
    await bridge.done;
    await until(
      () => devices.device(found.id).presence?.reason === "DEVICE_BRIDGE_OFFLINE",
      10_000,
    );
    await assert.rejects(devices.startDevice(found.id, { caller: owner }), {
      code: "DEVICE_UNAVAILABLE",
      reason: "DEVICE_BRIDGE_OFFLINE",
    });
    bridge = run(t, place.home.bin, ["start"], place.env);
    await until(() => devices.device(found.id).presence?.online === true, 30_000);
    await until(() => devices.device(created.id).presence?.online === true, 10_000);
    assert.deepEqual(
      (await (await f.request("/api/devices")).json()).devices
        .map((device) => device.id)
        .sort(),
      [found.id, created.id].sort(),
    );
    assert.deepEqual(devices.permission(session, found.id), { use: true, manage: false });

    // Unpaired: the records go, every simulator stays on the Mac.
    const removed = await f.request(`/api/devices/bridges/${bridgeId}`, {
      method: "DELETE",
    });
    assert.equal(removed.status, 204);
    const ended = await bridge.done;
    assert.equal(ended.code, 0, ended.stdout + ended.stderr);
    assert.deepEqual((await (await f.request("/api/devices")).json()).devices, []);
    assert.ok(xcode.device(OWNER_UDID));
    assert.ok(xcode.device(createdUdid));
    assert.deepEqual(
      xcode.simctlCalls().filter((argv) => ["erase", "delete"].includes(argv[0])),
      [],
    );
    assert.ok(!bridge.output().includes(token), "the token is never logged");
  },
);
