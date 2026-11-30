import test from "node:test";
import assert from "node:assert/strict";
import { iosRouter } from "../../server/features/device-bridges/client/ios/ios-router.js";
import { REQUESTS } from "../../server/features/device-bridges/client/ios/ios-channels.js";

// One `ios.*` table for a Mac's simulators and iPhones (client/ios/ios-router.js),
// routed by the udid's form, against recording stand-ins for both sides.
const SIMULATOR = "273E72B3-F994-4214-8E57-55DDDF660859";
const IPHONE = "00008150-001234560A38801C";
const OLD_IPHONE = "0123456789abcdef0123456789abcdef01234567";

function sides({ iphoneMessages = {} } = {}) {
  const calls = [];
  const simulators = {
    messages: Object.fromEntries(
      [...REQUESTS, "ios.settings"].map((type) => [
        type,
        (message) => (calls.push(["simulator", type, message]), { side: "simulator" }),
      ]),
    ),
    open: (channel, message) => (calls.push(["simulator", "open", message]), "sim"),
  };
  simulators.messages["ios.settings"] = (message) => (
    calls.push(["simulator", "ios.settings", message]),
    { apps: message.apps }
  );
  const iphones = {
    messages: iphoneMessages,
    open: (channel, message) => (calls.push(["iphone", "open", message]), "phone"),
    setTeam: async (team) => (calls.push(["iphone", "setTeam", team]), { team }),
  };
  const router = iosRouter({ simulators, iphones });
  return { calls, router: Object.assign(router, { simulators, iphones }) };
}

test("a simulator UDID goes to the simulators, an iPhone UDID to the iPhones", async () => {
  const { calls, router } = sides({
    iphoneMessages: { "ios.apps": () => ({ side: "iphone" }) },
  });
  assert.deepEqual(await router.messages["ios.apps"]({ udid: SIMULATOR }), {
    side: "simulator",
  });
  assert.deepEqual(await router.messages["ios.apps"]({ udid: IPHONE }), {
    side: "iphone",
  });
  assert.deepEqual(await router.messages["ios.apps"]({ udid: OLD_IPHONE }), {
    side: "iphone",
  });
  // Anything else is the simulators' to refuse.
  assert.deepEqual(await router.messages["ios.apps"]({ udid: "nonsense" }), {
    side: "simulator",
  });
  assert.deepEqual(await router.messages["ios.create"]({ name: "x" }), {
    side: "simulator",
  });
  assert.equal(router.open({ kind: "ios" }, { op: "logs", udid: IPHONE }), "phone");
  assert.equal(router.open({ kind: "ios" }, { op: "logs", udid: SIMULATOR }), "sim");
  assert.equal(calls.filter(([side]) => side === "iphone").length, 1);
});

test("an iPhone has no lifecycle, and what its side does not serve is not supported", async () => {
  const { calls, router } = sides({
    // Even a handler the iPhones' side might offer for boot is never reached.
    iphoneMessages: { "ios.boot": () => assert.fail("reached") },
  });
  for (const type of [
    "ios.boot",
    "ios.shutdown",
    "ios.erase",
    "ios.delete",
    "ios.launch",
  ])
    await assert.rejects(router.messages[type]({ udid: IPHONE }), {
      code: "DEVICE_NOT_SUPPORTED",
    });
  assert.deepEqual(calls, []);
});

test("ios.prepare goes to its target; ios.settings splits team and apps", async () => {
  const { calls, router } = sides({
    iphoneMessages: { "ios.prepare": () => ({ side: "iphone" }) },
  });
  assert.deepEqual(await router.messages["ios.prepare"]({}), { side: "simulator" });
  assert.deepEqual(await router.messages["ios.prepare"]({ target: "iphone" }), {
    side: "iphone",
  });
  await assert.rejects(router.messages["ios.prepare"]({ target: "tv" }), {
    code: "DEVICE_BRIDGE_VERB_REFUSED",
  });
  calls.length = 0;
  assert.deepEqual(await router.messages["ios.settings"]({ apps: true }), { apps: true });
  assert.deepEqual(await router.messages["ios.settings"]({ team: null }), { team: null });
  assert.deepEqual(
    await router.messages["ios.settings"]({ team: "ABCDE12345", apps: false }),
    { team: "ABCDE12345", apps: false },
  );
  assert.deepEqual(calls, [
    ["simulator", "ios.settings", { apps: true }],
    ["iphone", "setTeam", null],
    ["iphone", "setTeam", "ABCDE12345"],
    ["simulator", "ios.settings", { apps: false }],
  ]);
  await assert.rejects(router.messages["ios.settings"]({}), {
    code: "DEVICE_BRIDGE_VERB_REFUSED",
  });
});

test("ios.settings applies apps and team each on its own and reports each result", async () => {
  const { calls, router } = sides();
  const refuse = (code) => async () => {
    throw Object.assign(new Error(code), { code });
  };
  // A team Xcode does not list: the apps switch is applied anyway.
  router.iphones.setTeam = refuse("DEVICE_BRIDGE_TEAM_UNKNOWN");
  assert.deepEqual(
    await router.messages["ios.settings"]({ team: "ZZZZZ99999", apps: false }),
    { apps: false, refused: { team: "DEVICE_BRIDGE_TEAM_UNKNOWN" } },
  );
  assert.deepEqual(calls.at(-1), ["simulator", "ios.settings", { apps: false }]);
  // Alone, the refusal is the answer's failure.
  await assert.rejects(router.messages["ios.settings"]({ team: "ZZZZZ99999" }), {
    code: "DEVICE_BRIDGE_TEAM_UNKNOWN",
  });
  // The other way round.
  router.iphones.setTeam = async (team) => ({ team });
  router.simulators.messages["ios.settings"] = () => {
    throw Object.assign(new Error("x"), { code: "DEVICE_BRIDGE_CONFIG_FAILED" });
  };
  assert.deepEqual(await router.messages["ios.settings"]({ team: null, apps: true }), {
    team: null,
    refused: { apps: "DEVICE_BRIDGE_CONFIG_FAILED" },
  });
});
