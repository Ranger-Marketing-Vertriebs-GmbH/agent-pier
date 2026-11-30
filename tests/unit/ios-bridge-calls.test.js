import test from "node:test";
import assert from "node:assert/strict";
import { IPHONE_REQUEST_BUDGET_MS } from "../../server/features/device-bridges/protocol/ios-budgets.js";
import {
  iosBridgeCalls,
  iosFailure,
} from "../../server/features/devices/ios/ios-bridge-calls.js";
import { collect, muxPair } from "../helpers/device-bridge-link.js";

// The iOS calls both sources of a Mac share (devices/ios/ios-bridge-calls.js), with a
// real mux pair standing in for the bridge.
const record = {
  id: "d-000000000001",
  bridge: { id: "b-000000000001", identity: "00008110-0000000000000001" },
};

function setup({ budgets = { apps: 1000, launch: 1000 }, onOpen, failure } = {}) {
  const { server, client } = muxPair({ onOpen });
  const state = { linked: true };
  const calls = iosBridgeCalls({
    reach: () => {
      if (!state.linked)
        throw Object.assign(Error("away"), {
          code: "DEVICE_UNAVAILABLE",
          reason: "DEVICE_BRIDGE_OFFLINE",
        });
      return server;
    },
    link: () => (state.linked ? { mux: server } : null),
    offline: () => Object.assign(Error("away"), { code: "DEVICE_UNAVAILABLE" }),
    budgets,
    channelMs: { logs: 1000 },
    ...(failure && { failure }),
  });
  return { calls, server, client, state };
}

test("iosBridgeCalls answers a request within its budget and maps a closed link to DEVICE_BRIDGE_OFFLINE", async () => {
  const s = setup();
  const asked = [];
  s.client.onMessage("ios.apps", (message) => {
    asked.push(message);
    return { apps: [] };
  });
  // The udid is the record's, and the type is never the caller's.
  assert.deepEqual(await s.calls.ios(record, "apps", { all: true, t: "ios.erase" }), {
    apps: [],
  });
  assert.equal(asked[0].t, "ios.apps");
  assert.equal(asked[0].udid, record.bridge.identity);
  assert.equal(asked[0].all, true);
  // An op without a budget is the caller's mistake.
  await assert.rejects(s.calls.ios(record, "erase"), TypeError);
  // The link closes under a request.
  s.client.onMessage("ios.launch", () => new Promise(() => {}));
  const pending = s.calls.ios(record, "launch", { bundleId: "com.example.app" });
  setImmediate(() => s.server.close());
  await assert.rejects(pending, {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_BRIDGE_OFFLINE",
  });
  // While the device is not there, nothing is sent.
  s.state.linked = false;
  await assert.rejects(s.calls.ios(record, "apps"), { code: "DEVICE_UNAVAILABLE" });
});

test("a request the bridge does not answer within its budget is DEVICE_BRIDGE_TIMEOUT", async () => {
  const s = setup({ budgets: { apps: 30 } });
  s.client.onMessage("ios.apps", () => new Promise(() => {}));
  await assert.rejects(s.calls.ios(record, "apps"), { code: "DEVICE_BRIDGE_TIMEOUT" });
});

test("iosStream yields the channel's bytes, errors with the refusal and is closed with close()", async () => {
  const s = setup({
    onOpen: async (channel, message) => {
      if (message.udid !== record.bridge.identity) throw Error("wrong udid");
      if (message.tag === "refuse")
        throw Object.assign(Error("x"), { code: "DEVICE_IPHONE_DISCONNECTED" });
      if (message.tag === "hold") return;
      channel.stream(0).end(Buffer.from("line\n"));
    },
    failure: (error) =>
      iosFailure(error, {
        gone: ["DEVICE_IPHONE_DISCONNECTED"],
        fallback: "DEVICE_IPHONE_FAILED",
      }),
  });
  assert.equal(String(await collect(await s.calls.iosStream(record, "logs"))), "line\n");
  await assert.rejects(s.calls.iosStream(record, "logs", { tag: "refuse" }), {
    code: "DEVICE_UNAVAILABLE",
    reason: "DEVICE_IPHONE_DISCONNECTED",
  });
  const held = await s.calls.iosStream(record, "logs", { tag: "hold" });
  assert.equal(s.calls.channels.size, 1);
  const ended = new Promise((resolve) => held.once("close", resolve));
  s.calls.close();
  held.destroy();
  await ended;
  assert.equal(s.calls.channels.size, 0);
  await assert.rejects(s.calls.iosStream(record, "video"), TypeError);
});

test("iosFailure maps an iPhone's refusals by the source's words", () => {
  const iphone = (error) =>
    iosFailure(error, {
      gone: ["DEVICE_IPHONE_DISCONNECTED"],
      fallback: "DEVICE_IPHONE_FAILED",
    });
  assert.deepEqual(
    { ...iphone({ code: "DEVICE_IPHONE_DISCONNECTED" }) },
    { code: "DEVICE_UNAVAILABLE", status: 409, reason: "DEVICE_IPHONE_DISCONNECTED" },
  );
  assert.deepEqual(
    { ...iphone({ code: "PROTOCOL", detail: "bad" }) },
    { code: "DEVICE_IPHONE_FAILED", status: 409, detail: "PROTOCOL: bad" },
  );
  assert.equal(iphone({ code: "DEVICE_LOCKED" }).code, "DEVICE_LOCKED");
  // The simulators' words stay as they were.
  assert.equal(
    iosFailure({ code: "DEVICE_SIMULATOR_MISSING" }).reason,
    "DEVICE_SIMULATOR_MISSING",
  );
  assert.equal(iosFailure({ code: "WHATEVER" }).code, "DEVICE_SIMULATOR_FAILED");
});

test("an iPhone has budgets for its requests and none for a lifecycle", () => {
  for (const op of ["apps", "install", "launch", "terminate", "openurl", "push"])
    assert.ok(IPHONE_REQUEST_BUDGET_MS[op] > 0, op);
  for (const op of ["ui.screen", "ui.tap", "ui.swipe", "ui.type", "ui.key"])
    assert.equal(IPHONE_REQUEST_BUDGET_MS[op], 90_000, op);
  assert.equal(IPHONE_REQUEST_BUDGET_MS.install, 600_000);
  // Lifecycle requests do not exist for an iPhone.
  for (const op of ["create", "boot", "shutdown", "erase", "delete"])
    assert.equal(Object.hasOwn(IPHONE_REQUEST_BUDGET_MS, op), false, op);
});
