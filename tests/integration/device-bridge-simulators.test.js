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
import {
  IOS_RUNTIME,
  IPHONE_17,
  fakeWdaRunner,
  fakeXcode,
  releaseFetch,
} from "../helpers/fake-xcode.js";
import { subscribe, until } from "../helpers/live-hub-subscriber.js";
import { issue } from "../helpers/session-mcp.js";

// The iOS Simulators of a paired Mac as devices (devices/simulator-source.js), on a
// whole application with the real bridge client in this process (fake-bridge.js)
// and the fake Xcode behind it (fake-xcode.js: simctl on a simulator set of the
// test's own, the fake WebDriverAgent). Nothing here reaches a real simulator, the
// default set or the network.
const timeout = 120_000;
const OWNER_UDID = "5A1E0000-0000-4000-8000-0000000000A1";
const owner = { kind: "owner" };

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

// An application with a paired, online fake Mac whose own simulator "Owner's
// iPhone" (OWNER_UDID) is found.
async function macApp(t, { simulators, created = [] } = {}) {
  const xcode = fakeXcode(t, {
    simulators: simulators ?? [{ name: "Owner's iPhone", udid: OWNER_UDID }],
  });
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
  // What the bridge created for an earlier pairing (client/ios/created.js).
  if (created.length) {
    const folder = path.join(path.dirname(bridge.home.config), "ios");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, "created.json"),
      JSON.stringify({ udids: created }),
    );
  }
  await bridge.start().online();
  const { hub } = f.application.deviceBridges;
  const mac = bridge.bridgeId;
  const count = simulators?.length ?? 1;
  await until(() => hub.listed(mac) && hub.simulators(mac).length === count, 10_000);
  const devices = f.application.devices;
  const post = async (endpoint, body) => {
    const response = await f.request(endpoint, { method: "POST", body });
    return { status: response.status, body: await response.json() };
  };
  const add = (body) => post(`/api/devices/bridges/${mac}/simulators`, body);
  const create = (body) =>
    post("/api/devices", { platform: "ios", bridgeId: mac, ...body });
  const view = (id) => devices.device(id);
  const simctl = (command) => xcode.simctlCalls().filter((argv) => argv[0] === command);
  const wda = () => hub.connection(mac)?.hello.capabilities["ios-simulator"].wda;
  return { f, xcode, bridge, hub, mac, devices, post, add, create, view, simctl, wda };
}

test(
  "a found simulator is a device only once the owner adds it, for use only; start boots it and stop shuts it down",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    assert.deepEqual((await (await m.f.request("/api/devices")).json()).devices, []);
    const listed = m.f.application.deviceBridges.view().bridges[0].simulators;
    assert.deepEqual(
      listed.map(({ udid, name, deviceId }) => ({ udid, name, deviceId })),
      [{ udid: OWNER_UDID, name: "Owner's iPhone", deviceId: null }],
    );
    // Nothing fetched WebDriverAgent yet: no simulator is a device.
    assert.equal(m.wda().state, "absent");

    const added = await m.add({ udid: OWNER_UDID });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const device = added.body;
    assert.equal(device.name, "Owner's iPhone");
    assert.equal(device.kind, "simulator");
    assert.equal(device.platform, "ios");
    assert.equal(device.owned, false);
    assert.deepEqual(device.place, { kind: "bridge", id: m.mac, name: "Studio" });
    assert.deepEqual(device.presence, { online: true, reason: null });
    assert.equal(device.state, "stopped");
    // The topic names the device the found simulator is now.
    assert.equal(
      m.f.application.deviceBridges.view().bridges[0].simulators[0].deviceId,
      device.id,
    );
    // Adding asked the Mac to fetch the UI driver.
    await until(() => m.wda().state === "ready", 10_000);
    assert.equal(m.f.application.audit.list({ action: "device.added" }).events.length, 1);

    assert.deepEqual(await m.add({ udid: OWNER_UDID }), {
      status: 409,
      body: {
        code: "DEVICE_BRIDGE_SIMULATOR_ADDED",
        error: "DEVICE_BRIDGE_SIMULATOR_ADDED",
      },
    });
    assert.equal(
      (await m.add({ udid: "5A1E0000-0000-4000-8000-0000000000FF" })).body.code,
      "DEVICE_BRIDGE_SIMULATOR_NOT_FOUND",
    );

    await m.devices.startDevice(device.id, { caller: owner });
    assert.equal(m.view(device.id).state, "running");
    assert.equal(m.xcode.device(OWNER_UDID).state, "Booted");
    await m.devices.stopDevice(device.id, { caller: owner });
    assert.equal(m.view(device.id).state, "stopped");
    assert.equal(m.xcode.device(OWNER_UDID).state, "Shutdown");

    // Reset and delete never reach a found simulator: the owner only forgets it.
    await assert.rejects(m.devices.reset(device.id, { caller: owner }), {
      code: "DEVICE_NOT_SUPPORTED",
    });
    const forgot = await m.f.request(`/api/devices/${device.id}`, { method: "DELETE" });
    assert.equal(forgot.status, 204);
    assert.deepEqual(m.simctl("erase"), []);
    assert.deepEqual(m.simctl("delete"), []);
    assert.equal(m.xcode.device(OWNER_UDID).name, "Owner's iPhone");
    assert.deepEqual((await (await m.f.request("/api/devices")).json()).devices, []);
  },
);

test(
  "a grant to reset and delete a found simulator is stored as use only, and a session cannot delete it",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: device } = await m.add({ udid: OWNER_UDID, name: "Mine" });
    const issued = await issue(m.f);
    const saved = await m.f.request(`/api/sessions/${issued.session.id}/devices`, {
      method: "PUT",
      body: { devices: [{ deviceId: device.id, manage: true }], create: false },
    });
    assert.equal(saved.status, 200);
    const session = { kind: "session", id: issued.session.id };
    assert.deepEqual(m.devices.permission(session, device.id), {
      use: true,
      manage: false,
    });
    await assert.rejects(m.devices.remove(device.id, { caller: session }), {
      code: "DEVICE_NOT_SUPPORTED",
    });
    assert.deepEqual(m.simctl("delete"), []);
  },
);

test(
  "the owner's create picks the newest runtime and the first iPhone; a session with a create grant creates its own",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const made = await m.create({ name: "Checkout" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const created = made.body;
    assert.equal(created.kind, "simulator");
    assert.equal(created.owned, true);
    assert.equal(created.state, "stopped");
    assert.deepEqual(created.presence, { online: true, reason: null });
    // simctl create <name> <type> <runtime>: iOS 26.5 is the newest, and the
    // probe's first iPhone is the 17 Pro.
    assert.deepEqual(m.simctl("create"), [
      [
        "create",
        "Checkout",
        "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro",
        IOS_RUNTIME,
      ],
    ]);
    const record = m.devices.store.get(created.id);
    assert.ok(m.xcode.device(record.bridge.identity), "the simulator exists on the Mac");
    // Asked once more for what the Mac does not report.
    assert.equal((await m.create({ name: "Other", runtime: "iOS-1" })).status, 400);
    assert.equal(
      (await m.post("/api/devices", { platform: "ios", bridgeId: "b-000000000099" }))
        .status,
      404,
    );

    // A session the owner lets create devices.
    const issued = await issue(m.f);
    await m.f.request(`/api/sessions/${issued.session.id}/devices`, {
      method: "PUT",
      body: { devices: [], create: true },
    });
    const session = { kind: "session", id: issued.session.id, name: "Shop" };
    const own = await m.devices.create({
      name: "Session phone",
      creator: session,
      source: "simulator",
      options: m.devices.sources.simulator.placement(m.mac, { deviceType: IPHONE_17 }),
    });
    assert.deepEqual(m.devices.permission(session, own.id), { use: true, manage: true });
    await m.devices.startDevice(own.id, { caller: session });
    assert.equal(m.view(own.id).state, "running");
    await m.devices.reset(own.id, { caller: session });
    assert.equal(m.simctl("erase").length, 1);
    const udid = m.devices.store.get(own.id).bridge.identity;
    await m.devices.remove(own.id, { caller: session });
    assert.equal(m.xcode.device(udid), null);

    // At most 5 created per Mac, and 3 running there.
    for (const name of ["A", "B", "C", "D"])
      assert.equal((await m.create({ name })).status, 201, name);
    const sixth = await m.create({ name: "F" });
    assert.equal(sixth.status, 409);
    assert.equal(sixth.body.code, "DEVICE_LIMIT_TOTAL");
    assert.equal(sixth.body.place, m.mac);
    const ids = m.devices.store
      .list()
      .filter((entry) => entry.kind === "simulator")
      .map((entry) => entry.id);
    for (const id of ids.slice(0, 3)) await m.devices.startDevice(id, { caller: owner });
    await assert.rejects(m.devices.startDevice(ids[3], { caller: owner }), {
      code: "DEVICE_LIMIT_RUNNING",
      place: m.mac,
    });
    assert.equal(m.view(ids[3]).state, "stopped");
    // An owned simulator's delete deletes it on the Mac.
    const gone = m.devices.store.get(ids[4]).bridge.identity;
    const deleted = await m.f.request(`/api/devices/${ids[4]}`, { method: "DELETE" });
    assert.equal(deleted.status, 204);
    assert.equal(m.xcode.device(gone), null);
  },
);

test(
  "a simulator deleted in Xcode shows DEVICE_SIMULATOR_MISSING, is not recreated, and comes back with the same id",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: device } = await m.add({ udid: OWNER_UDID });
    const saved = m.xcode.device(OWNER_UDID);
    const all = m.xcode.devices();
    for (const list of Object.values(all.devices))
      list.splice(
        list.findIndex((entry) => entry.udid === OWNER_UDID),
        list.some((entry) => entry.udid === OWNER_UDID) ? 1 : 0,
      );
    fs.writeFileSync(path.join(m.xcode.state, "devices.json"), JSON.stringify(all));
    await until(
      () => m.view(device.id).presence?.reason === "DEVICE_SIMULATOR_MISSING",
      5000,
    );
    await assert.rejects(m.devices.startDevice(device.id, { caller: owner }), {
      code: "DEVICE_UNAVAILABLE",
      reason: "DEVICE_SIMULATOR_MISSING",
    });
    assert.deepEqual(m.simctl("create"), []);
    assert.deepEqual(m.simctl("boot"), []);
    m.xcode.simulator({ name: saved.name, udid: OWNER_UDID });
    await until(() => m.view(device.id).presence?.online === true, 5000);
    assert.deepEqual(
      (await (await m.f.request("/api/devices")).json()).devices.map((entry) => entry.id),
      [device.id],
    );
  },
);

test(
  "a shutdown outside AgentPier during a running call ends it with DEVICE_NOT_RUNNING within one poll",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: device } = await m.add({ udid: OWNER_UDID });
    await m.devices.startDevice(device.id, { caller: owner });
    m.xcode.behave({ delayMs: { launch: 15_000 } });
    const running = m.devices.call(
      device.id,
      ({ ios }) => ios("launch", { bundleId: "com.example.shop" }),
      { caller: owner },
    );
    await until(() => m.simctl("launch").length === 1, 5000);
    const at = Date.now();
    m.xcode.setState(OWNER_UDID, "Shutdown");
    await assert.rejects(running, { code: "DEVICE_NOT_RUNNING" });
    assert.ok(Date.now() - at < 2000, `${Date.now() - at} ms`);
    assert.equal(m.view(device.id).state, "stopped");
  },
);

test(
  "a removed runtime gives DEVICE_SIMULATOR_RUNTIME_MISSING",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: device } = await m.add({ udid: OWNER_UDID });
    const all = m.xcode.devices();
    for (const list of Object.values(all.devices))
      for (const entry of list) if (entry.udid === OWNER_UDID) entry.isAvailable = false;
    fs.writeFileSync(path.join(m.xcode.state, "devices.json"), JSON.stringify(all));
    await until(
      () => m.view(device.id).presence?.reason === "DEVICE_SIMULATOR_RUNTIME_MISSING",
      5000,
    );
  },
);

test(
  "the owner booting a found simulator in Simulator.app shows it running without AgentPier booting it",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: device } = await m.add({ udid: OWNER_UDID });
    m.xcode.setState(OWNER_UDID, "Booted");
    await until(() => m.view(device.id).state === "running", 5000);
    assert.deepEqual(m.simctl("boot"), []);
    assert.deepEqual(m.simctl("bootstatus"), []);
    // AgentPier did not boot it, so its idle stop leaves it alone.
    m.devices.runtimes.get(device.id).lastUse = 0;
    await m.devices.sweep();
    assert.equal(m.xcode.device(OWNER_UDID).state, "Booted");
    m.xcode.setState(OWNER_UDID, "Shutdown");
    await until(() => m.view(device.id).state === "stopped", 5000);
  },
);

test(
  "a call in flight when the link drops answers DEVICE_BRIDGE_OFFLINE within a second, and the simulator returns with its id and grants",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: device } = await m.add({ udid: OWNER_UDID });
    const issued = await issue(m.f);
    await m.f.request(`/api/sessions/${issued.session.id}/devices`, {
      method: "PUT",
      body: { devices: [{ deviceId: device.id, manage: false }], create: false },
    });
    const session = { kind: "session", id: issued.session.id };
    await m.devices.startDevice(device.id, { caller: session });
    m.xcode.behave({ delayMs: { launch: 15_000 } });
    const running = m.devices.call(
      device.id,
      ({ ios }) => ios("launch", { bundleId: "com.example.shop" }),
      { caller: session },
    );
    await until(() => m.simctl("launch").length === 1, 5000);
    const dropped = Date.now();
    m.bridge.dropLink();
    await assert.rejects(running, {
      code: "DEVICE_UNAVAILABLE",
      reason: "DEVICE_BRIDGE_OFFLINE",
    });
    assert.ok(Date.now() - dropped < 1000, `${Date.now() - dropped} ms`);
    assert.deepEqual(m.view(device.id).presence, {
      online: false,
      reason: "DEVICE_BRIDGE_OFFLINE",
    });
    m.xcode.behave({});
    // The client dials again by itself.
    await until(() => m.view(device.id).presence?.online === true, 30_000);
    assert.equal(m.view(device.id).state, "running");
    assert.deepEqual(m.devices.permission(session, device.id), {
      use: true,
      manage: false,
    });
    assert.deepEqual(
      await m.devices.call(device.id, ({ ios }) => ios("apps", {}), { caller: session }),
      { apps: [] },
    );
  },
);

test(
  "unpair closes the link with 4003, forgets the simulators and leaves every one on the Mac",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    await m.add({ udid: OWNER_UDID });
    const made = await m.create({ name: "Mine" });
    const udid = m.devices.store.get(made.body.id).bridge.identity;
    const removed = await m.f.request(`/api/devices/bridges/${m.mac}`, {
      method: "DELETE",
    });
    assert.equal(removed.status, 204);
    // The bridge heard 4003 and keeps its address only, unpaired.
    await until(() => readConfig(m.bridge.home)?.unpaired === true, 10_000);
    assert.equal(await m.bridge.stop(), 0);
    assert.deepEqual((await (await m.f.request("/api/devices")).json()).devices, []);
    assert.deepEqual(m.simctl("delete"), []);
    assert.deepEqual(m.simctl("erase"), []);
    assert.ok(m.xcode.device(OWNER_UDID));
    assert.ok(m.xcode.device(udid));
    assert.equal(
      m.f.application.audit.list({ action: "device.forgotten" }).events.length,
      2,
    );
  },
);

test("the owner asks a Mac to fetch WebDriverAgent again", { timeout }, async (t) => {
  const m = await macApp(t);
  const asked = await m.post(`/api/devices/bridges/${m.mac}/ios/prepare`, {
    retry: true,
  });
  assert.equal(asked.status, 202);
  assert.equal(asked.body.wda.version, m.wda().version);
  await until(() => m.wda().state === "ready", 10_000);
  assert.equal(
    (await m.post("/api/devices/bridges/b-000000000099/ios/prepare", {})).status,
    404,
  );
});

test(
  "the owner turns simulator apps off and on from AgentPier: the Mac writes its config and the topic follows",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const live = subscribe(m.f.application.live, "devices.bridges");
    t.after(() => live.stop());
    const appsOf = (frame) =>
      frame.data?.bridges?.[0]?.capabilities?.["ios-simulator"]?.apps;
    const put = async (body, mac = m.mac) => {
      const response = await m.f.request(`/api/devices/bridges/${mac}/simulator-apps`, {
        method: "PUT",
        body,
      });
      return { status: response.status, body: await response.json() };
    };
    const audited = (action) => m.f.application.audit.list({ action }).events;
    // On by default.
    assert.equal(readConfig(m.bridge.home).simulatorApps, undefined);
    assert.equal(m.hub.connection(m.mac).hello.capabilities["ios-simulator"].apps, true);

    const off = await put({ allowed: false });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    assert.deepEqual(off.body, { apps: false });
    assert.equal(readConfig(m.bridge.home).simulatorApps, false);
    assert.equal(fs.statSync(m.bridge.home.config).mode & 0o777, 0o600);
    await live.next((frame) => appsOf(frame) === false, 10_000);
    const [blocked] = audited("device-bridge.simulator-apps-blocked");
    assert.equal(blocked.resourceId, m.mac);
    assert.equal(blocked.source, "user");

    // `ios apps on` on the Mac and the switch in AgentPier: the last change wins.
    writeConfig(m.bridge.home, { ...readConfig(m.bridge.home), simulatorApps: true });
    await live.next((frame) => appsOf(frame) === true, 10_000);
    assert.deepEqual((await put({ allowed: false })).body, { apps: false });
    assert.deepEqual((await put({ allowed: true })).body, { apps: true });
    assert.equal(readConfig(m.bridge.home).simulatorApps, true);
    await live.next((frame) => appsOf(frame) === true, 10_000);
    assert.equal(audited("device-bridge.simulator-apps-allowed").length, 1);

    assert.equal((await put({ allowed: "no" })).status, 400);
    assert.equal((await put({})).body.code, "DEVICE_BRIDGE_SIMULATOR_APPS_INVALID");
    assert.equal((await put({ allowed: true }, "b-000000000099")).status, 404);
    // An offline Mac cannot be asked.
    assert.equal(await m.bridge.stop(), 0);
    await until(() => !m.hub.connection(m.mac), 10_000);
    const away = await put({ allowed: false });
    assert.equal(away.status, 409);
    assert.equal(away.body.code, "DEVICE_BRIDGE_OFFLINE");
    assert.equal(readConfig(m.bridge.home).simulatorApps, true);
  },
);

test(
  "a computer without iOS Simulators refuses the simulator apps switch",
  { timeout },
  async (t) => {
    const kit = fakeKit();
    const f = await applicationFixture(t, {
      deviceBridges: { kit: { manifest: kit.manifest, fetchImpl: kit.fetchImpl } },
    });
    const bridge = await fakeBridge(t, f, { name: "Linux box" });
    await bridge.start().online();
    const response = await f.request(
      `/api/devices/bridges/${bridge.bridgeId}/simulator-apps`,
      { method: "PUT", body: { allowed: false } },
    );
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, "DEVICE_BRIDGE_IOS_UNAVAILABLE");
    assert.equal(readConfig(bridge.home).simulatorApps, undefined);
  },
);

test(
  "a simulator the bridge created for an earlier pairing is AgentPier's again when the owner adds it",
  { timeout },
  async (t) => {
    const m = await macApp(t, { created: [OWNER_UDID] });
    await until(() => m.hub.simulators(m.mac)[0]?.created === true, 5000);
    const { status, body: device } = await m.add({ udid: OWNER_UDID, name: "Again" });
    assert.equal(status, 201);
    assert.equal(device.owned, true);
    const deleted = await m.f.request(`/api/devices/${device.id}`, { method: "DELETE" });
    assert.equal(deleted.status, 204);
    assert.equal(m.xcode.device(OWNER_UDID), null);
  },
);

test(
  "a create whose answer the link lost is kept and adopted from the Mac's list when it comes back",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    m.xcode.behave({ delayMs: { create: 2000 } });
    const making = m.create({ name: "Lost answer" });
    await until(() => m.simctl("create").length === 1, 5000);
    m.bridge.dropLink();
    const answer = await making;
    assert.equal(answer.status, 409);
    assert.equal(answer.body.reason, "DEVICE_BRIDGE_OFFLINE");
    const [draft] = m.devices.store.list();
    assert.equal(draft.bridge.identity, null);
    // The bridge made it all the same, and says so once it is back.
    await until(() => m.devices.store.get(draft.id).bridge.identity !== null, 30_000);
    const udid = m.devices.store.get(draft.id).bridge.identity;
    assert.equal(m.xcode.device(udid).name, "Lost answer");
    await until(() => m.view(draft.id).presence?.online === true, 5000);
    assert.equal(
      m.f.application.audit.list({ action: "device.created" }).events.length,
      1,
    );
  },
);
