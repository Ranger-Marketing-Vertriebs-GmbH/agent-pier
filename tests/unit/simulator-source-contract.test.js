import test from "node:test";
import assert from "node:assert/strict";
import { assertSource } from "../../server/features/devices/device-source.js";
import {
  SIMULATOR_LIMITS,
  createdOnMac,
  SimulatorSource,
  iosFailure,
  macName,
} from "../../server/features/devices/simulator-source.js";
import { muxPair } from "../helpers/device-bridge-link.js";

// The device source of a Mac's simulators (devices/simulator-source.js) against
// the contract of device-source.js, with a hub and a bridge store that are plain
// values and a real mux pair standing in for the bridge.
const UDID = "6F1C2B4A-0000-4000-8000-000000000001";
const mac = "b-000000000001";
const runtime = { id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5", name: "iOS 26.5" };
const iphone = {
  id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
  name: "iPhone 17",
};
const record = {
  id: "d-000000000001",
  name: "Owner's iPhone",
  source: "simulator",
  kind: "simulator",
  platform: "ios",
  owned: false,
  model: iphone.id,
  runtime: runtime.id,
  bridge: { id: mac, identity: UDID },
};
const ios = (fields = {}) => ({
  xcode: { version: "26.6", build: "17F113" },
  runtimes: [
    { ...runtime, version: "26.5" },
    {
      id: "com.apple.CoreSimulator.SimRuntime.iOS-18-6",
      name: "iOS 18.6",
      version: "18.6",
    },
  ],
  deviceTypes: [
    {
      id: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13",
      name: "iPad",
      family: "iPad",
    },
    { ...iphone, family: "iPhone" },
  ],
  wda: { version: "16.15.3", state: "ready", problem: null },
  apps: false,
  problem: null,
  ...fields,
});
const entry = (fields = {}) => ({
  udid: UDID,
  name: "Owner's iPhone",
  state: "shutdown",
  available: true,
  runtime,
  deviceType: iphone,
  created: false,
  ...fields,
});

function setup({
  paired = true,
  link = true,
  supported = true,
  capability = ios(),
  listed = true,
  simulators = [entry()],
  records = [record],
  answers = {},
  // Every draft here is one a create works on, unless a test says otherwise.
  creating = () => true,
} = {}) {
  const listeners = { connection: [], simulators: [] };
  const asked = [];
  const { server, client } = muxPair();
  for (const type of [
    "ios.create",
    "ios.boot",
    "ios.shutdown",
    "ios.erase",
    "ios.delete",
    "ios.prepare",
    "ios.launch",
  ])
    client.onMessage(type, async (message) => {
      asked.push(message);
      const answer = answers[type];
      return typeof answer === "function" ? answer(message) : (answer ?? {});
    });
  const state = { link, simulators, listed };
  const connection = () =>
    state.link
      ? {
          mux: server,
          supported,
          hello: { capabilities: { "ios-simulator": capability } },
        }
      : null;
  const hub = {
    connection,
    simulators: () => (state.link ? state.simulators : []),
    listed: () => state.link && state.listed,
    onConnection: (listener) => (listeners.connection.push(listener), () => {}),
    onSimulators: (listener) => (listeners.simulators.push(listener), () => {}),
  };
  const bridges = {
    get: (id) => {
      if (!paired)
        throw Object.assign(Error("gone"), {
          code: "DEVICE_BRIDGE_NOT_FOUND",
          status: 404,
        });
      return { id, name: "Studio" };
    },
  };
  const source = new SimulatorSource();
  const presence = [];
  const changes = [];
  const settled = [];
  source.onPresence = (id, value) => presence.push([id, value]);
  source.attach({
    hub,
    bridges,
    simulators: () => records,
    changed: () => changes.push(true),
    drafts: { creating, settle: (id, udid) => settled.push([id, udid]) },
  });
  const change = (fields) => {
    Object.assign(state, fields);
    for (const listener of listeners.simulators) listener(mac, state.simulators);
  };
  return {
    source,
    presence,
    changes,
    settled,
    listeners,
    asked,
    server,
    client,
    change,
    connection,
    hub,
  };
}

test("assertSource(new SimulatorSource()) passes; it manages and does not count", () => {
  const source = assertSource(new SimulatorSource());
  assert.equal(source.counted, false);
  assert.equal(source.managed, true);
  // Before the hub attaches every simulator is offline.
  assert.equal(source.availability(record), "DEVICE_BRIDGE_OFFLINE");
});

test("availability names why a simulator is not there", () => {
  const cases = [
    [{}, null],
    [{ paired: false }, "DEVICE_BRIDGE_UNPAIRED"],
    [{ link: false }, "DEVICE_BRIDGE_OFFLINE"],
    [{ supported: false }, "DEVICE_BRIDGE_OUTDATED"],
    [{ capability: null }, "DEVICE_BRIDGE_IOS_UNAVAILABLE"],
    [{ capability: ios({ problem: "XCODE_LICENSE" }) }, "DEVICE_BRIDGE_IOS_UNAVAILABLE"],
    // The Mac has not listed its simulators on this link yet.
    [{ listed: false, simulators: [] }, "DEVICE_BRIDGE_OFFLINE"],
    [{ simulators: [] }, "DEVICE_SIMULATOR_MISSING"],
    [{ simulators: [entry({ available: false })] }, "DEVICE_SIMULATOR_RUNTIME_MISSING"],
  ];
  for (const [options, expected] of cases)
    assert.equal(
      setup(options).source.availability(record),
      expected,
      JSON.stringify(options),
    );
  // A simulator being created has no udid yet: its Mac is what counts.
  const draft = { ...record, owned: true, bridge: { id: mac, identity: null } };
  assert.equal(setup({ simulators: [] }).source.availability(draft), null);
  // A draft no create works on waits for the Mac's list.
  assert.equal(
    setup({ creating: () => false }).source.availability(draft),
    "DEVICE_SIMULATOR_MISSING",
  );
  assert.equal(
    setup({ capability: null }).source.availability(draft),
    "DEVICE_BRIDGE_IOS_UNAVAILABLE",
  );
});

test("state follows the Mac's list, and presence carries it at every change", () => {
  const s = setup();
  assert.deepEqual(s.presence.at(-1), [
    record.id,
    { online: true, reason: null, state: "stopped" },
  ]);
  for (const [mine, theirs] of [
    ["booted", "running"],
    ["booting", "starting"],
    ["shutting-down", "stopping"],
    ["shutdown", "stopped"],
  ]) {
    s.change({ simulators: [entry({ state: mine })] });
    assert.equal(s.source.state(record).state, theirs);
  }
  s.change({ simulators: [entry({ state: "booted" })] });
  assert.deepEqual(s.presence.at(-1)[1], {
    online: true,
    reason: null,
    state: "running",
  });
  s.change({ simulators: [] });
  assert.deepEqual(s.presence.at(-1)[1], {
    online: false,
    reason: "DEVICE_SIMULATOR_MISSING",
    state: "stopped",
  });
  assert.equal(s.source.state(record).state, "stopped");
  assert.equal(s.source.placeName(record), "Studio");
  assert.deepEqual(s.source.found(mac, UDID), null);
  s.change({ simulators: [entry()] });
  assert.deepEqual(s.source.found(mac, UDID), {
    name: "Owner's iPhone",
    model: iphone.id,
    runtime: runtime.id,
    created: false,
  });
});

test("the lifecycle asks the bridge, and create resolves the udid as the patch", async () => {
  const NEW = "6F1C2B4A-0000-4000-8000-0000000000AA";
  const s = setup({ answers: { "ios.create": { udid: NEW } } });
  const draft = {
    ...record,
    name: "Ägent phone",
    owned: true,
    bridge: { id: mac, identity: null },
  };
  assert.deepEqual(await s.source.create(draft), { bridge: { id: mac, identity: NEW } });
  const own = { ...record, owned: true };
  assert.deepEqual(await s.source.start(own), { serial: null });
  await s.source.stop(own);
  assert.deepEqual(await s.source.reset(own), { image: null });
  await s.source.remove(own);
  assert.deepEqual(
    s.asked.map(({ t, udid, name, deviceType, runtime: version }) => ({
      t,
      ...(udid && { udid }),
      ...(name && { name, deviceType, runtime: version }),
    })),
    [
      // simctl takes a name that begins with a letter or digit.
      {
        t: "ios.create",
        name: "AgentPier Ägent phone",
        deviceType: iphone.id,
        runtime: runtime.id,
      },
      { t: "ios.boot", udid: UDID },
      { t: "ios.shutdown", udid: UDID },
      { t: "ios.erase", udid: UDID },
      { t: "ios.delete", udid: UDID },
    ],
  );
});

test("a found simulator is never erased or deleted: refused before anything is sent", async () => {
  const s = setup();
  await assert.rejects(s.source.reset(record), { code: "DEVICE_SIMULATOR_NOT_OWNED" });
  await assert.rejects(s.source.remove(record), { code: "DEVICE_SIMULATOR_NOT_OWNED" });
  assert.deepEqual(s.asked, []);
});

test("an owned simulator deleted on the Mac already is removed without a word to it", async () => {
  const s = setup({ simulators: [] });
  await s.source.remove({ ...record, owned: true });
  assert.deepEqual(s.asked, []);
});

test("a simulator has no adb: exec refuses DEVICE_NOT_SUPPORTED", async () => {
  const s = setup();
  await assert.rejects(s.source.exec(record, ["shell", "id"]), {
    code: "DEVICE_NOT_SUPPORTED",
    action: "exec-ios",
  });
  assert.deepEqual(s.source.ports(record), []);
  assert.equal(await s.source.diskBytes(record), 0);
  assert.deepEqual(await s.source.reclaim([record]), []);
});

test("ios sends the typed request with the udid and maps the bridge's refusals", async () => {
  const s = setup({
    answers: {
      "ios.launch": (message) => {
        if (message.bundleId === "com.example.gone")
          throw Object.assign(Error("x"), { code: "DEVICE_APP_NOT_INSTALLED" });
        return { pid: 42 };
      },
    },
  });
  assert.deepEqual(await s.source.ios(record, "launch", { bundleId: "com.example.a" }), {
    pid: 42,
  });
  assert.equal(s.asked.at(-1).udid, UDID);
  await assert.rejects(s.source.ios(record, "launch", { bundleId: "com.example.gone" }), {
    code: "DEVICE_APP_NOT_INSTALLED",
  });
  await assert.rejects(s.source.ios(record, "nonsense", {}), TypeError);
  // A simulator that is not there is refused before anything is sent.
  const away = setup({ simulators: [] });
  await assert.rejects(away.source.ios(record, "launch", { bundleId: "com.example.a" }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_SIMULATOR_MISSING",
  });
  assert.deepEqual(away.asked, []);
});

test("a call whose signal aborts answers DEVICE_ADB_CANCELLED, a boot DEVICE_START_CANCELLED", async () => {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const s = setup({
    answers: { "ios.launch": () => held.then(() => ({})), "ios.boot": () => held },
  });
  const controller = new AbortController();
  const launch = s.source.ios(record, "launch", { bundleId: "a.b" }, controller);
  const boot = s.source.start(record, controller);
  controller.abort();
  await assert.rejects(launch, { code: "DEVICE_ADB_CANCELLED" });
  await assert.rejects(boot, { code: "DEVICE_START_CANCELLED" });
  release({});
});

test("a link that ends under a request answers DEVICE_UNAVAILABLE with its reason", () => {
  const offline = Object.assign(Error("x"), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
  assert.equal(iosFailure(offline), offline);
  assert.deepEqual(
    { ...iosFailure({ code: "DEVICE_BRIDGE_CLOSED" }) },
    { code: "DEVICE_UNAVAILABLE", status: 409, reason: "DEVICE_BRIDGE_OFFLINE" },
  );
  assert.equal(
    iosFailure({ code: "DEVICE_BRIDGE_TIMEOUT" }).code,
    "DEVICE_BRIDGE_TIMEOUT",
  );
  assert.equal(
    iosFailure({ code: "DEVICE_SIMULATOR_MISSING" }).reason,
    "DEVICE_SIMULATOR_MISSING",
  );
  assert.deepEqual(
    { ...iosFailure({ code: "PROTOCOL", detail: "bad" }) },
    { code: "DEVICE_SIMULATOR_FAILED", status: 409, detail: "PROTOCOL: bad" },
  );
});

test("iosStream yields the channel's bytes and errors with the bridge's refusal", async () => {
  const s = setup();
  s.client.onOpen = undefined;
  const { server, client } = muxPair({
    onOpen: async (channel, message) => {
      if (message.op === "logs")
        throw Object.assign(Error("x"), { code: "DEVICE_NOT_RUNNING" });
      if (message.op === "pull") {
        // Too large once the first bytes went out.
        channel.stream(0).write(Buffer.from("partial"));
        setTimeout(() => channel.close("DEVICE_FILE_TOO_LARGE"), 20);
        return;
      }
      const out = channel.stream(0);
      out.end(Buffer.from(`png of ${message.udid}`));
      await channel.exitWith({ code: 0 });
    },
  });
  void client;
  const source = s.source;
  source.hub.connection = () => ({
    mux: server,
    supported: true,
    hello: { capabilities: { "ios-simulator": ios() } },
  });
  const stream = await source.iosStream(record, "screenshot", { type: "png" });
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  assert.equal(Buffer.concat(chunks).toString(), `png of ${UDID}`);
  const pull = await source.iosStream(record, "pull", { bundleId: "a.b", path: "x" });
  await assert.rejects(
    (async () => {
      for await (const chunk of pull) void chunk;
    })(),
    { code: "DEVICE_FILE_TOO_LARGE" },
  );
  await assert.rejects(source.iosStream(record, "logs", {}), {
    code: "DEVICE_NOT_RUNNING",
  });
  await assert.rejects(source.iosStream(record, "shell", {}), TypeError);
});

test("admit keeps the Mac's limits per bridge, with the bridge as place", () => {
  const s = setup();
  const own = (n, state = "stopped", bridge = mac) => ({
    record: { id: `d-${n}`, owned: true, bridge: { id: bridge } },
    state,
  });
  const created = Array.from({ length: SIMULATOR_LIMITS.created }, (_, n) => own(n));
  const draft = { ...record, owned: true, bridge: { id: mac, identity: null } };
  assert.throws(() => s.source.admit(draft, "create", { devices: created }), {
    code: "DEVICE_LIMIT_TOTAL",
    place: mac,
  });
  // Another Mac's, and found ones, do not count.
  s.source.admit(draft, "create", {
    devices: [
      ...created.slice(1),
      own(9, "stopped", "b-000000000002"),
      { record: { id: "d-f", owned: false, bridge: { id: mac } }, state: "stopped" },
    ],
  });
  const running = Array.from({ length: SIMULATOR_LIMITS.running }, (_, n) =>
    own(n, n ? "running" : "starting"),
  );
  assert.throws(() => s.source.admit(record, "start", { devices: running }), {
    code: "DEVICE_LIMIT_RUNNING",
    place: mac,
  });
  s.source.admit(record, "start", { devices: running.slice(1) });
});

test("admit counts the Mac's created simulators as the bridge does: listed and owned, drafts too", () => {
  const udid = (n) => `5A1E0000-0000-4000-8000-00000000000${n}`;
  // Two the Mac lists as created but nobody added (an earlier pairing), one of them
  // also an owned record, and a found one.
  const s = setup({
    simulators: [
      entry({ udid: udid(1), created: true }),
      entry({ udid: udid(2), created: true }),
      entry({ udid: udid(3), created: false }),
    ],
  });
  const owned = (n, identity) => ({
    record: { id: `d-${n}`, owned: true, bridge: { id: mac, identity } },
    state: "stopped",
  });
  const draft = { ...record, owned: true, bridge: { id: mac, identity: null } };
  const devices = [
    owned(1, udid(1)), // listed too: counted once
    owned(4, null), // a draft without a udid yet
    owned(5, udid(5)),
  ];
  // 1, 2 (listed only), the draft and 5: four, so one more fits.
  s.source.admit(draft, "create", { devices });
  assert.throws(
    () => s.source.admit(draft, "create", { devices: [...devices, owned(6, udid(6))] }),
    {
      code: "DEVICE_LIMIT_TOTAL",
      place: mac,
    },
  );
  assert.equal(
    createdOnMac({
      owned: devices.map(({ record: r }) => ({ id: r.id, udid: r.bridge.identity })),
      listed: s.hub.simulators(mac),
    }),
    4,
  );
});

test("placement picks the newest runtime and the first iPhone, and checks what is asked", () => {
  const s = setup();
  assert.deepEqual(s.source.placement(mac), {
    bridgeId: mac,
    deviceType: iphone.id,
    runtime: runtime.id,
  });
  assert.throws(() => s.source.placement(mac, { runtime: "iOS-1" }), {
    code: "DEVICE_INPUT_INVALID",
    status: 400,
  });
  assert.throws(
    () => setup({ capability: ios({ problem: "NO_RUNTIME" }) }).source.placement(mac),
    {
      code: "DEVICE_BRIDGE_IOS_UNAVAILABLE",
    },
  );
  assert.throws(() => setup({ link: false }).source.placement(mac), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
  assert.throws(() => setup({ paired: false }).source.placement(mac), {
    code: "DEVICE_BRIDGE_NOT_FOUND",
  });
});

test("a welcome of a bridge with simulator records asks it once to prepare WebDriverAgent", async () => {
  const s = setup();
  const connection = s.connection();
  for (const listener of s.listeners.connection) listener(mac, connection);
  for (const listener of s.listeners.connection) listener(mac, connection);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(s.asked.filter((message) => message.t === "ios.prepare").length, 1);
  // A bridge without simulator records is not asked.
  const none = setup({ records: [] });
  for (const listener of none.listeners.connection) listener(mac, none.connection());
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(none.asked.length, 0);
});

test("what a call passes never overrides the request's type", async () => {
  const s = setup();
  await s.source.ios(record, "launch", { t: "ios.erase", bundleId: "a.b" });
  assert.deepEqual(
    s.asked.map((message) => message.t),
    ["ios.launch"],
  );
  assert.equal(s.asked[0].udid, UDID);
  // Nor the udid.
  await s.source.ios(record, "launch", { udid: "OTHER", bundleId: "a.b" });
  assert.equal(s.asked[1].udid, UDID);
});

test("a name for simctl begins with a letter or digit and keeps whole characters", () => {
  assert.equal(macName("Shop"), "Shop");
  assert.equal(macName("Ägent"), "AgentPier Ägent");
  const long = macName(`a${"👋".repeat(40)}`);
  assert.ok(long.length <= 64, String(long.length));
  assert.equal(long.isWellFormed(), true);
});

test("a refusal of the Mac's own limit names the bridge as place", async () => {
  const limit = (code) => () => {
    throw Object.assign(Error(code), { code });
  };
  const s = setup({
    answers: {
      "ios.boot": limit("DEVICE_LIMIT_RUNNING"),
      "ios.create": limit("DEVICE_LIMIT_TOTAL"),
    },
  });
  await assert.rejects(s.source.start({ ...record, owned: true }), {
    code: "DEVICE_LIMIT_RUNNING",
    place: mac,
  });
  await assert.rejects(
    s.source.create({ ...record, owned: true, bridge: { id: mac, identity: null } }),
    { code: "DEVICE_LIMIT_TOTAL", place: mac },
  );
});

test("prepare refuses a bridge of an older protocol", async () => {
  await assert.rejects(setup({ supported: false }).source.prepare(mac), {
    code: "DEVICE_BRIDGE_OUTDATED",
  });
});

test("an added or created simulator changes the bridges' topic, and unpair drops its uploads", async () => {
  const s = setup();
  s.source.announce(record);
  assert.equal(s.changes.length, 1);
  s.source.calls.uploads.set(mac, {});
  s.source.forget(mac);
  assert.equal(s.source.calls.uploads.has(mac), false);
});

const draftOf = (id, name, createdAt) => ({
  ...record,
  id,
  name,
  owned: true,
  createdAt,
  bridge: { id: mac, identity: null },
});

test("a create the Mac may have done is kept as a draft; one refused before it was sent is not", async () => {
  const s = setup({ answers: { "ios.create": () => new Promise(() => {}) } });
  const draft = draftOf("d-0000000000d1", "Lost", Date.now());
  const pending = s.source.create(draft);
  await new Promise((resolve) => setTimeout(resolve, 20));
  s.server.close(
    Object.assign(Error("gone"), {
      code: "DEVICE_UNAVAILABLE",
      reason: "DEVICE_BRIDGE_OFFLINE",
    }),
  );
  const error = await pending.catch((failure) => failure);
  assert.equal(error.code, "DEVICE_UNAVAILABLE");
  assert.equal(s.source.keepsDraft(draft, error), true);
  const offline = setup({ link: false });
  const refused = await offline.source.create(draft).catch((failure) => failure);
  assert.equal(refused.reason, "DEVICE_BRIDGE_OFFLINE");
  assert.equal(offline.source.keepsDraft(draft, refused), false);
});

test("the Mac's list settles a draft: adopted by its created simulator of that name, dropped once none came in time", () => {
  const NEW = "6F1C2B4A-0000-4000-8000-0000000000C1";
  const late = draftOf("d-0000000000d1", "Lost", Date.now());
  const old = draftOf("d-0000000000d2", "Never", Date.now() - 10 * 60_000);
  const young = draftOf("d-0000000000d3", "Young", Date.now());
  const busy = draftOf("d-0000000000d4", "Busy", Date.now() - 10 * 60_000);
  const s = setup({
    records: [record, late, old, young, busy],
    creating: (id) => id === busy.id,
  });
  s.change({
    simulators: [
      entry(),
      entry({ udid: NEW, name: "Lost", created: true }),
      // The owner's own simulator of that name is no match.
      entry({ udid: "6F1C2B4A-0000-4000-8000-0000000000C2", name: "Young" }),
    ],
  });
  assert.deepEqual(s.settled, [
    [late.id, NEW],
    [old.id, null],
  ]);
});

test("a simulator just created is there until the Mac's first list names it", async () => {
  const NEW = "6F1C2B4A-0000-4000-8000-0000000000AB";
  const s = setup({ answers: { "ios.create": { udid: NEW } } });
  await s.source.create(draftOf("d-0000000000d5", "Fresh", Date.now()));
  const made = { ...record, owned: true, bridge: { id: mac, identity: NEW } };
  assert.equal(s.source.availability(made), null);
  assert.equal(s.source.state(made).state, "stopped");
  s.change({ simulators: [entry(), entry({ udid: NEW, created: true })] });
  s.change({ simulators: [entry()] });
  // Once listed, a list without it means it is gone.
  assert.equal(s.source.availability(made), "DEVICE_SIMULATOR_MISSING");
});
