import test from "node:test";
import assert from "node:assert/strict";
import {
  IOS_ANSWER_MARGIN_MS,
  IPHONE_REQUEST_BUDGET_MS,
} from "../../server/features/device-bridges/protocol/ios-budgets.js";
import { assertSource } from "../../server/features/devices/device-source.js";
import {
  IPHONE_REQUEST_MS,
  IphoneSource,
} from "../../server/features/devices/iphone-source.js";
import { muxPair } from "../helpers/device-bridge-link.js";

// The device source of the iPhones plugged into a paired Mac
// (devices/iphone-source.js) against the contract of device-source.js, with a hub
// and a bridge store that are plain values and a real mux pair standing in for the
// bridge.
const UDID = "00008110-0000000000000001";
const mac = "b-000000000001";
const record = {
  id: "d-000000000001",
  name: "Test iPhone",
  source: "iphone",
  kind: "phone",
  platform: "ios",
  owned: false,
  bridge: { id: mac, identity: UDID },
};
const capability = (fields = {}) => ({
  xcode: { version: "26.6", build: "17F113" },
  devicectl: "518.33",
  teams: [{ id: "ABCDE12345", name: "Test Developer" }],
  team: { id: "ABCDE12345", name: "Test Developer" },
  wda: { version: "16.15.3", state: "absent", problem: null },
  problem: null,
  ...fields,
});
const entry = (fields = {}) => ({
  udid: UDID,
  name: "Test iPhone",
  model: "iPhone 17 Pro Max",
  os: "27.2.1",
  transport: "usb",
  state: "ready",
  ...fields,
});

function setup({
  paired = true,
  link = true,
  supported = true,
  device = capability(),
  listed = true,
  iphones = [entry()],
  records = [record],
  answers = {},
} = {}) {
  const listeners = { connection: [], iphones: [] };
  const asked = [];
  const { server, client } = muxPair();
  for (const type of ["ios.forget", "ios.apps", "ios.erase", "ios.boot"])
    client.onMessage(type, async (message) => {
      asked.push(message);
      const answer = answers[type];
      return typeof answer === "function" ? answer(message) : (answer ?? {});
    });
  const state = { link, iphones, listed, device, supported };
  const connection = () =>
    state.link
      ? {
          mux: server,
          supported: state.supported,
          hello: { capabilities: { "ios-device": state.device } },
        }
      : null;
  const hub = {
    connection,
    iphones: () => (state.link ? state.iphones : []),
    listed: (_bridgeId, kind) => kind === "iphones" && state.link && state.listed,
    onConnection: (listener) => (listeners.connection.push(listener), () => {}),
    onIphones: (listener) => (listeners.iphones.push(listener), () => {}),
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
  const logged = [];
  const noted = [];
  const source = new IphoneSource({
    log: (line) => logged.push(line),
    note: (line) => noted.push(line),
  });
  const presence = [];
  source.onPresence = (id, value) => presence.push([id, value]);
  source.attach({ hub, bridges, iphones: () => records });
  const change = (fields) => {
    Object.assign(state, fields);
    for (const listener of listeners.iphones) listener(mac, state.iphones);
  };
  const relink = (fields) => {
    Object.assign(state, fields);
    for (const listener of listeners.connection) listener(mac, connection());
  };
  return { source, presence, asked, logged, noted, change, relink, server, client };
}

test("assertSource passes; an iPhone is neither managed nor counted", () => {
  const source = assertSource(new IphoneSource());
  assert.equal(source.counted, false);
  assert.equal(source.managed, false);
  // Before the hub attaches every iPhone is offline.
  assert.equal(source.availability(record), "DEVICE_BRIDGE_OFFLINE");
  assert.deepEqual(source.state(record), { state: "stopped", serial: null });
});

test("availability names why an iPhone is not there", () => {
  const cases = [
    [{}, null],
    [{ paired: false }, "DEVICE_BRIDGE_UNPAIRED"],
    [{ link: false }, "DEVICE_BRIDGE_OFFLINE"],
    [{ supported: false }, "DEVICE_BRIDGE_OUTDATED"],
    [{ device: null }, "DEVICE_BRIDGE_IPHONE_UNAVAILABLE"],
    [
      { device: capability({ problem: "XCODE_LICENSE" }) },
      "DEVICE_BRIDGE_IPHONE_UNAVAILABLE",
    ],
    // While devicectl fails, an iPhone the Mac listed is judged by the list alone.
    [{ device: capability({ problem: "DEVICECTL_FAILED" }) }, null],
    [
      {
        device: capability({ problem: "DEVICECTL_FAILED" }),
        iphones: [entry({ state: "unpaired" })],
      },
      "DEVICE_IPHONE_UNPAIRED",
    ],
    [
      { device: capability({ problem: "DEVICECTL_FAILED" }), listed: false, iphones: [] },
      "DEVICE_BRIDGE_IPHONE_UNAVAILABLE",
    ],
    // The phone's own step comes before the Mac's team, but not before a Mac that
    // cannot serve iPhones at all.
    [
      { device: capability({ problem: "TEAM_NOT_SET", team: null }), iphones: [] },
      "DEVICE_IPHONE_DISCONNECTED",
    ],
    [
      {
        device: capability({ problem: "TEAM_FREE" }),
        iphones: [entry({ state: "unpaired" })],
      },
      "DEVICE_IPHONE_UNPAIRED",
    ],
    [
      {
        device: capability({ problem: "XCODE_LICENSE" }),
        iphones: [entry({ state: "unpaired" })],
      },
      "DEVICE_BRIDGE_IPHONE_UNAVAILABLE",
    ],
    [{ device: capability({ problem: "TEAM_FREE" }) }, "DEVICE_IPHONE_NEEDS_SIGNING"],
    [
      { device: capability({ problem: "XCODE_NO_ACCOUNT" }) },
      "DEVICE_IPHONE_NEEDS_SIGNING",
    ],
    [{ device: capability({ team: null }) }, "DEVICE_IPHONE_NEEDS_SIGNING"],
    // A failed UI driver build keeps apps, files and logs working.
    [
      { device: capability({ wda: { state: "failed", problem: "WDA_SIGNING_FAILED" } }) },
      null,
    ],
    // The Mac has not listed its iPhones on this link yet.
    [{ listed: false, iphones: [] }, "DEVICE_BRIDGE_OFFLINE"],
    [{ iphones: [] }, "DEVICE_IPHONE_DISCONNECTED"],
    [{ iphones: [entry({ state: "disconnected" })] }, "DEVICE_IPHONE_DISCONNECTED"],
    [{ iphones: [entry({ state: "unpaired" })] }, "DEVICE_IPHONE_UNPAIRED"],
    [
      { iphones: [entry({ state: "developer-mode-off" })] },
      "DEVICE_IPHONE_DEVELOPER_MODE_OFF",
    ],
    [{ iphones: [entry({ state: "preparing" })] }, "DEVICE_IPHONE_PREPARING"],
    [{ iphones: [entry({ state: "os-too-old" })] }, "DEVICE_IPHONE_OS_TOO_OLD"],
  ];
  for (const [options, expected] of cases)
    assert.equal(
      setup(options).source.availability(record),
      expected,
      JSON.stringify(options),
    );
});

test("presence follows the link, the capability and the list, and state follows presence", () => {
  const s = setup();
  assert.deepEqual(s.presence.at(-1), [record.id, { online: true, reason: null }]);
  assert.deepEqual(s.source.state(record), { state: "running", serial: null });
  // The cable comes out.
  s.change({ iphones: [] });
  assert.deepEqual(s.presence.at(-1), [
    record.id,
    { online: false, reason: "DEVICE_IPHONE_DISCONNECTED" },
  ]);
  assert.deepEqual(s.source.state(record), { state: "stopped", serial: null });
  // Back in: the same record is there again.
  s.change({ iphones: [entry()] });
  assert.deepEqual(s.presence.at(-1), [record.id, { online: true, reason: null }]);
  // The owner turns the team off on the Mac.
  s.relink({ device: capability({ team: null, problem: "TEAM_NOT_SET" }) });
  assert.deepEqual(s.presence.at(-1), [
    record.id,
    { online: false, reason: "DEVICE_IPHONE_NEEDS_SIGNING" },
  ]);
  s.relink({ link: false });
  assert.deepEqual(s.presence.at(-1), [
    record.id,
    { online: false, reason: "DEVICE_BRIDGE_OFFLINE" },
  ]);
});

test("start resolves while there, stop does nothing, and the lifecycle is not supported", async () => {
  const s = setup();
  assert.deepEqual(await s.source.start(record), { serial: null });
  assert.equal(await s.source.stop(record), undefined);
  for (const [call, action] of [
    ["create", "create"],
    ["reset", "reset"],
    ["remove", "delete"],
    ["exec", "exec-ios"],
  ])
    await assert.rejects(s.source[call](record, ["shell", "id"]), {
      code: "DEVICE_NOT_SUPPORTED",
      action,
    });
  // Nothing reached the bridge.
  assert.deepEqual(s.asked, []);
  const away = setup({ iphones: [entry({ state: "unpaired" })] });
  await assert.rejects(away.source.start(record), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_IPHONE_UNPAIRED",
  });
  assert.deepEqual(s.source.ports(record), []);
  assert.equal(await s.source.diskBytes(record), 0);
  assert.deepEqual(await s.source.reclaim([record]), []);
});

test("ios sends a typed request with the iPhone's udid, and maps the bridge's refusals", async () => {
  const s = setup({
    answers: {
      "ios.apps": (message) => {
        if (message.all)
          throw Object.assign(Error("x"), { code: "DEVICE_IPHONE_DISCONNECTED" });
        return { apps: [{ bundleId: "com.example.app" }] };
      },
    },
  });
  assert.deepEqual(await s.source.ios(record, "apps", {}), {
    apps: [{ bundleId: "com.example.app" }],
  });
  assert.deepEqual(s.asked.at(-1), { t: "ios.apps", id: s.asked.at(-1).id, udid: UDID });
  await assert.rejects(s.source.ios(record, "apps", { all: true }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_IPHONE_DISCONNECTED",
  });
  // A lifecycle request does not exist for an iPhone.
  await assert.rejects(s.source.ios(record, "erase", {}), TypeError);
  await assert.rejects(s.source.iosStream(record, "nope", {}), TypeError);
  const away = setup({ iphones: [] });
  await assert.rejects(away.source.ios(record, "apps", {}), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_IPHONE_DISCONNECTED",
  });
});

test("forgetting an iPhone asks its Mac once to remove the UI driver, and a failure is only logged", async () => {
  const s = setup();
  await s.source.forgotten(record);
  assert.deepEqual(
    s.asked.map((message) => [message.t, message.udid]),
    [["ios.forget", UDID]],
  );
  assert.ok(IPHONE_REQUEST_MS.forget > 0);
  assert.deepEqual(s.logged, []);
  const refused = setup({
    answers: {
      "ios.forget": () => {
        throw Object.assign(Error("x"), { code: "DEVICE_IPHONE_FAILED" });
      },
    },
  });
  await refused.source.forgotten(record);
  assert.equal(refused.logged.length, 1);
  assert.match(refused.logged[0], /DEVICE_IPHONE_FAILED/);
  assert.doesNotMatch(refused.logged[0], new RegExp(UDID));
  // A Mac that is away is not asked.
  const away = setup({ link: false });
  await away.source.forgotten(record);
  assert.deepEqual([away.asked, away.logged], [[], []]);
});

test("a bridge that cannot remove the UI driver yet is only noted, not warned about", async () => {
  const s = setup({
    answers: {
      "ios.forget": () => {
        throw Object.assign(Error("x"), { code: "DEVICE_BRIDGE_UNHANDLED" });
      },
    },
  });
  await s.source.forgotten(record);
  assert.deepEqual(s.logged, []);
  assert.equal(s.noted.length, 1);
  assert.doesNotMatch(s.noted[0], new RegExp(UDID));
});

test("found answers the Mac's entry and ready names the Mac's own reason", () => {
  const s = setup();
  assert.deepEqual(s.source.found(mac, UDID), entry());
  assert.equal(s.source.found(mac, "00008110-0000000000000009"), null);
  assert.equal(s.source.found(mac, null), null);
  assert.equal(s.source.ready(mac), null);
  // Nothing is added while devicectl fails.
  assert.equal(
    setup({ device: capability({ problem: "DEVICECTL_FAILED" }) }).source.ready(mac),
    "DEVICE_BRIDGE_IPHONE_UNAVAILABLE",
  );
  assert.equal(
    setup({ device: capability({ problem: "TEAM_UNKNOWN" }) }).source.ready(mac),
    "DEVICE_IPHONE_NEEDS_SIGNING",
  );
  assert.equal(s.source.placeName(record), "Studio");
  assert.equal(setup({ paired: false }).source.placeName(record), null);
});

test("AgentPier waits for each iPhone request its budget on the bridge and a margin", () => {
  assert.deepEqual(
    Object.keys(IPHONE_REQUEST_MS).sort(),
    Object.keys(IPHONE_REQUEST_BUDGET_MS).sort(),
  );
  for (const [op, budget] of Object.entries(IPHONE_REQUEST_BUDGET_MS))
    assert.equal(IPHONE_REQUEST_MS[op], budget + IOS_ANSWER_MARGIN_MS, op);
});
