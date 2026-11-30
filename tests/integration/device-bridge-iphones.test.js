import test from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { Mux } from "../../server/features/device-bridges/protocol/mux.js";
import { applicationFixture } from "../helpers/application.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { connect, issue } from "../helpers/session-mcp.js";
import { signedInUser } from "../helpers/users.js";

// The iPhones plugged into a paired Mac as devices (devices/iphone-source.js, the
// owner's POST /api/devices/bridges/:id/iphones) on a whole application. The Mac is
// a bridge link of the test's own: a real mux over the bridge socket that says
// hello with the `ios-device` capability, lists iPhones and answers the requests
// AgentPier sends. Nothing here reaches a real phone, devicectl or usbmuxd.
const timeout = 60_000;
const READY = "00008110-0000000000000001";
const DEV_OFF = "00008110-0000000000000002";
const device = {
  xcode: { version: "26.6", build: "17F113" },
  devicectl: "518.33",
  teams: [{ id: "ABCDE12345", name: "Test Developer" }],
  team: { id: "ABCDE12345", name: "Test Developer" },
  wda: { version: "16.15.3", state: "absent", problem: null },
  problem: null,
};
const iphone = (udid, fields = {}) => ({
  udid,
  name: "Test iPhone",
  model: "iPhone 17 Pro Max",
  os: "27.2.1",
  transport: "usb",
  state: "ready",
  ...fields,
});
const errorOf = (result) => JSON.parse(result.content[0].text);

// An application with a paired Mac whose link is this test's mux, and that lists
// `iphones`. `asked` keeps every request the Mac got.
async function macApp(
  t,
  {
    iphones = [iphone(READY)],
    capabilities = { "ios-device": device },
    forget = () => ({}),
    deviceBridges,
  } = {},
) {
  const f = await applicationFixture(t, deviceBridges ? { deviceBridges } : {});
  const made = await f.request("/api/devices/bridges/pairing", { method: "POST" });
  const { code } = await made.json();
  const claimed = await fetch(`${f.url}/bridge/claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name: "Studio" }),
  });
  const { token, bridgeId } = await claimed.json();
  const ws = new WebSocket(`${f.url.replace("http", "ws")}/bridge/connect`, {
    headers: { authorization: `Bearer ${token}` },
  });
  t.after(() => ws.terminate());
  const mux = new Mux({
    side: "client",
    send: (frame) => ws.send(frame),
    bufferedAmount: () => ws.bufferedAmount,
  });
  ws.on("message", (data, binary) => mux.receive(binary ? data : String(data)));
  ws.on("error", () => {});
  const asked = [];
  // What happened on the link, in order: each request's type and the link's end.
  const events = [];
  ws.on("close", () => events.push("closed"));
  const answers = {
    "ios.forget": (message) => forget(message),
    "ios.apps": () => ({ apps: [] }),
    "ios.settings": (message) =>
      message.team === "ZZZZZ99999"
        ? { refused: { team: "DEVICE_BRIDGE_TEAM_UNKNOWN" } }
        : { team: message.team ? { id: message.team, name: "Test Developer" } : null },
    "ios.prepare": () => ({
      wda: { version: "16.15.3", state: "building", problem: null },
    }),
  };
  for (const type of [
    "ios.forget",
    "ios.apps",
    "ios.erase",
    "ios.settings",
    "ios.prepare",
  ])
    mux.onMessage(type, async (message) => {
      asked.push(message);
      events.push(`${message.t} ${message.udid ?? ""}`.trim());
      const answer = await (answers[type]?.(message) ?? {});
      events.push(`answered ${message.t} ${message.udid ?? ""}`.trim());
      return answer;
    });
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("unexpected-response", (_req, res) => reject(Error(`${res.statusCode}`)));
  });
  mux.send({
    t: "hello",
    protocol: 1,
    os: "darwin",
    arch: "arm64",
    capabilities,
  });
  const { hub } = f.application.deviceBridges;
  await until(() => hub.online(bridgeId), 5000);
  const list = (entries) => {
    mux.send({ t: "iphones", list: entries });
    return until(() => hub.listed(bridgeId, "iphones"), 5000);
  };
  if (capabilities["ios-device"]) {
    await list(iphones);
    await until(() => hub.iphones(bridgeId).length === iphones.length, 5000);
  }
  const add = async (body) => {
    const response = await f.request(`/api/devices/bridges/${bridgeId}/iphones`, {
      method: "POST",
      body,
    });
    return { status: response.status, body: await response.json() };
  };
  const found = () =>
    f.application.deviceBridges.view().bridges.find((entry) => entry.id === bridgeId)
      .iphones;
  const listed = async () => (await (await f.request("/api/devices")).json()).devices;
  return { f, bridgeId, mux, asked, events, list, add, found, listed };
}

test(
  "a found iPhone is not in GET /api/devices until the owner adds it, and only when it is ready",
  { timeout },
  async (t) => {
    const m = await macApp(t, {
      iphones: [iphone(READY), iphone(DEV_OFF, { state: "developer-mode-off" })],
    });
    assert.deepEqual(await m.listed(), []);
    assert.deepEqual(
      m.found().map((entry) => [entry.udid, entry.state, entry.deviceId]),
      [
        [READY, "ready", null],
        [DEV_OFF, "developer-mode-off", null],
      ],
    );
    // An iPhone in state developer-mode-off cannot be added and the refusal names
    // the state.
    const off = await m.add({ udid: DEV_OFF });
    assert.deepEqual(
      [off.status, off.body.code, off.body.state],
      [409, "DEVICE_BRIDGE_IPHONE_NOT_READY", "developer-mode-off"],
    );
    const missing = await m.add({ udid: "00008110-0000000000000009" });
    assert.deepEqual(
      [missing.status, missing.body.code],
      [404, "DEVICE_BRIDGE_IPHONE_NOT_FOUND"],
    );
    // An added iPhone lists kind phone, platform ios, place bridge.
    const added = await m.add({ udid: READY });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.deepEqual(
      (({ name, source, kind, platform, place, state, presence, image }) => ({
        name,
        source,
        kind,
        platform,
        place,
        state,
        presence,
        image,
      }))(added.body),
      {
        name: "Test iPhone",
        source: "iphone",
        kind: "phone",
        platform: "ios",
        place: { kind: "bridge", id: m.bridgeId, name: "Studio" },
        state: "running",
        presence: { online: true, reason: null },
        image: null,
      },
    );
    assert.deepEqual(
      (await m.listed()).map((entry) => entry.id),
      [added.body.id],
    );
    await until(() => m.found()[0].deviceId === added.body.id, 3000);
    const twice = await m.add({ udid: READY, name: "Again" });
    assert.deepEqual(
      [twice.status, twice.body.code],
      [409, "DEVICE_BRIDGE_IPHONE_ADDED"],
    );
    const [row] = m.f.application.audit.list({ action: "device.added" }).events;
    assert.equal(row.resourceId, added.body.id);
    // Nothing was asked of the Mac by adding.
    assert.deepEqual(m.asked, []);
  },
);

test(
  "an added iPhone is granted for use only; reset and delete answer DEVICE_NOT_SUPPORTED, and the idle sweep never stops it",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: phone } = await m.add({ udid: READY, name: "Phone" });
    const issued = await issue(m.f);
    const saved = await m.f.request(`/api/sessions/${issued.session.id}/devices`, {
      method: "PUT",
      body: { devices: [{ deviceId: phone.id, manage: true }], create: false },
    });
    assert.equal(saved.status, 200);
    // No manage grant, whatever the form asked.
    assert.equal((await saved.json()).devices[0].manage, false);
    const client = await connect(t, m.f, issued);
    const call = (name, args) => client.callTool({ name, arguments: args });
    for (const tool of ["device_reset", "device_delete"]) {
      const refused = errorOf(await call(tool, { device: "Phone" }));
      // The session has the device: the refusal is the iPhone's, not the grant's.
      assert.equal(refused.code, "DEVICE_NOT_SUPPORTED", `${tool} ${refused.code}`);
    }
    const { devices } = m.f.application;
    await assert.rejects(devices.reset(phone.id, { caller: { kind: "owner" } }), {
      code: "DEVICE_NOT_SUPPORTED",
    });
    // Nothing reached the Mac.
    assert.deepEqual(m.asked, []);
    devices.idleMs = 0;
    devices.idleCapMs = 0;
    await devices.sweep();
    assert.equal(devices.device(phone.id).state, "running");
  },
);

test(
  "an unplugged iPhone is unavailable at once and the same device comes back",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: phone } = await m.add({ udid: READY });
    const { devices } = m.f.application;
    await m.list([]);
    await until(() => devices.device(phone.id).presence?.online === false, 3000);
    assert.deepEqual(devices.device(phone.id).presence, {
      online: false,
      reason: "DEVICE_IPHONE_DISCONNECTED",
    });
    assert.equal(devices.device(phone.id).state, "stopped");
    m.mux.send({ t: "iphones", list: [iphone(READY)] });
    await until(() => devices.device(phone.id).presence?.online === true, 3000);
    assert.equal(devices.device(phone.id).state, "running");
    assert.deepEqual(
      (await m.listed()).map((entry) => entry.id),
      [phone.id],
    );
  },
);

test(
  "forgetting an iPhone sends ios.forget once and removes the record and grants",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const { body: phone } = await m.add({ udid: READY });
    const issued = await issue(m.f);
    await m.f.request(`/api/sessions/${issued.session.id}/devices`, {
      method: "PUT",
      body: { devices: [{ deviceId: phone.id, manage: false }], create: false },
    });
    assert.equal(
      m.f.application.sessionDeviceGrants.grantsOf(issued.session.id).length,
      1,
    );
    const removed = await m.f.request(`/api/devices/${phone.id}`, { method: "DELETE" });
    assert.equal(removed.status, 204);
    await until(() => m.asked.length > 0, 3000);
    assert.deepEqual(
      m.asked.map((message) => [message.t, message.udid]),
      [["ios.forget", READY]],
    );
    assert.deepEqual(await m.listed(), []);
    assert.equal(
      m.f.application.sessionDeviceGrants.grantsOf(issued.session.id).length,
      0,
    );
    await until(() => m.found()[0]?.deviceId === null, 3000);
    const [row] = m.f.application.audit.list({ action: "device.forgotten" }).events;
    assert.equal(row.resourceId, phone.id);
  },
);

test(
  "removing an iPhone answers once its Mac removed the UI driver",
  { timeout },
  async (t) => {
    let done = false;
    const m = await macApp(t, {
      forget: () =>
        new Promise((resolve) =>
          setTimeout(() => {
            done = true;
            resolve({ removed: true });
          }, 300),
        ),
    });
    const { body: phone } = await m.add({ udid: READY });
    const removed = await m.f.request(`/api/devices/${phone.id}`, { method: "DELETE" });
    assert.equal(removed.status, 204);
    assert.equal(done, true, "the answer waited for the Mac");
  },
);

test(
  "removing an iPhone whose Mac does not answer the forget ends after the bound",
  { timeout },
  async (t) => {
    const m = await macApp(t, {
      forget: () => new Promise(() => {}),
      deviceBridges: { forgetWaitMs: 300 },
    });
    const { body: phone } = await m.add({ udid: READY });
    const started = Date.now();
    const removed = await m.f.request(`/api/devices/${phone.id}`, { method: "DELETE" });
    assert.equal(removed.status, 204);
    assert.ok(Date.now() - started < 5000);
    assert.deepEqual(await m.listed(), []);
  },
);

test(
  "unpairing a Mac asks it to remove the UI driver from each added iPhone before its link closes",
  { timeout },
  async (t) => {
    const OTHER = "00008110-0000000000000003";
    const m = await macApp(t, {
      iphones: [iphone(READY), iphone(OTHER, { name: "Second iPhone" })],
      forget: () =>
        new Promise((resolve) => setTimeout(() => resolve({ removed: true }), 100)),
    });
    await m.add({ udid: READY });
    await m.add({ udid: OTHER, name: "Second" });
    const response = await m.f.request(`/api/devices/bridges/${m.bridgeId}`, {
      method: "DELETE",
    });
    assert.equal(response.status, 204);
    await until(() => m.events.includes("closed"), 5000);
    const closed = m.events.indexOf("closed");
    for (const udid of [READY, OTHER]) {
      const answered = m.events.indexOf(`answered ios.forget ${udid}`);
      assert.ok(answered >= 0 && answered < closed, JSON.stringify(m.events));
    }
    assert.deepEqual(await m.listed(), []);
  },
);

test(
  "a Mac that does not answer the forgets is unpaired after the bound",
  { timeout },
  async (t) => {
    const m = await macApp(t, {
      forget: () => new Promise(() => {}),
      deviceBridges: { forgetWaitMs: 300 },
    });
    await m.add({ udid: READY });
    const started = Date.now();
    const response = await m.f.request(`/api/devices/bridges/${m.bridgeId}`, {
      method: "DELETE",
    });
    assert.equal(response.status, 204);
    assert.ok(Date.now() - started < 5000);
    await until(() => m.events.includes("closed"), 5000);
    assert.deepEqual(await m.listed(), []);
    assert.equal(m.f.application.deviceBridges.view().bridges.length, 0);
  },
);

test("a restricted user gets 404 on the new route", { timeout }, async (t) => {
  const m = await macApp(t);
  const { cookie } = await signedInUser(m.f);
  const response = await m.f.request(`/api/devices/bridges/${m.bridgeId}/iphones`, {
    method: "POST",
    headers: { cookie },
    body: { udid: READY },
  });
  assert.equal(response.status, 404);
  assert.equal(JSON.stringify(await response.json()).includes("DEVICE"), false);
  assert.deepEqual(await m.listed(), []);
});

test(
  "a Mac whose hello has no ios-device is never sent an Apple team or an iPhone prepare",
  { timeout },
  async (t) => {
    // A bridge from before iPhones: it knows neither field and would take an
    // iPhone prepare for a simulator one.
    const m = await macApp(t, { capabilities: {} });
    const team = await m.f.request(`/api/devices/bridges/${m.bridgeId}/ios-team`, {
      method: "PUT",
      body: { team: "ABCDE12345" },
    });
    assert.deepEqual(
      [team.status, (await team.json()).code],
      [409, "DEVICE_BRIDGE_IPHONE_UNAVAILABLE"],
    );
    const prepare = await m.f.request(`/api/devices/bridges/${m.bridgeId}/ios/prepare`, {
      method: "POST",
      body: { target: "iphone", retry: true },
    });
    assert.deepEqual(
      [prepare.status, (await prepare.json()).code],
      [409, "DEVICE_BRIDGE_IPHONE_UNAVAILABLE"],
    );
    assert.deepEqual(m.asked, []);
  },
);

test(
  "a Mac with ios-device gets the owner's Apple team and the iPhones' prepare, audited",
  { timeout },
  async (t) => {
    const m = await macApp(t);
    const put = (body) =>
      m.f.request(`/api/devices/bridges/${m.bridgeId}/ios-team`, {
        method: "PUT",
        body,
      });
    const chosen = await put({ team: "ABCDE12345" });
    assert.equal(chosen.status, 200);
    assert.deepEqual(await chosen.json(), {
      team: { id: "ABCDE12345", name: "Test Developer" },
    });
    const cleared = await put({ team: null });
    assert.deepEqual(await cleared.json(), { team: null });
    // A team Xcode does not list is the Mac's refusal; a malformed one never leaves.
    const unknown = await put({ team: "ZZZZZ99999" });
    assert.deepEqual(
      [unknown.status, (await unknown.json()).code],
      [409, "DEVICE_BRIDGE_TEAM_UNKNOWN"],
    );
    const malformed = await put({ team: "abc" });
    assert.deepEqual(
      [malformed.status, (await malformed.json()).code],
      [409, "DEVICE_BRIDGE_TEAM_UNKNOWN"],
    );
    // No team field, or one that is no string (null clears it): a bad request.
    for (const body of [{}, { team: 7 }, { team: ["ABCDE12345"] }]) {
      const bad = await put(body);
      assert.deepEqual(
        [bad.status, (await bad.json()).code],
        [400, "DEVICE_INPUT_INVALID"],
        JSON.stringify(body),
      );
    }
    const prepare = await m.f.request(`/api/devices/bridges/${m.bridgeId}/ios/prepare`, {
      method: "POST",
      body: { target: "iphone", retry: true },
    });
    assert.equal(prepare.status, 202);
    assert.deepEqual(await prepare.json(), {
      wda: { version: "16.15.3", state: "building", problem: null },
    });
    const odd = await m.f.request(`/api/devices/bridges/${m.bridgeId}/ios/prepare`, {
      method: "POST",
      body: { target: "ipad" },
    });
    assert.deepEqual(
      [odd.status, (await odd.json()).code],
      [400, "DEVICE_INPUT_INVALID"],
    );
    assert.deepEqual(
      m.asked.map(({ t: type, team: id, target, retry }) => ({
        type,
        ...(id !== undefined && { team: id }),
        ...(target !== undefined && { target }),
        ...(retry !== undefined && { retry }),
      })),
      [
        { type: "ios.settings", team: "ABCDE12345" },
        { type: "ios.settings", team: null },
        { type: "ios.settings", team: "ZZZZZ99999" },
        { type: "ios.prepare", target: "iphone", retry: true },
      ],
    );
    // Only the team field goes: never the simulators' apps switch.
    assert.ok(m.asked.every((message) => !("apps" in message)));
    const audited = (action) =>
      m.f.application.audit.list({ action }).events.map((event) => event.resourceId);
    assert.deepEqual(audited("device-bridge.ios-team-set"), [m.bridgeId]);
    assert.deepEqual(audited("device-bridge.ios-team-cleared"), [m.bridgeId]);
  },
);

test("a restricted user gets 404 on ios-team", { timeout }, async (t) => {
  const m = await macApp(t);
  const { cookie } = await signedInUser(m.f);
  const response = await m.f.request(`/api/devices/bridges/${m.bridgeId}/ios-team`, {
    method: "PUT",
    headers: { cookie },
    body: { team: "ABCDE12345" },
  });
  assert.equal(response.status, 404);
  assert.deepEqual(m.asked, []);
});
