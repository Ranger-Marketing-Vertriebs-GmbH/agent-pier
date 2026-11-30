import test from "node:test";
import assert from "node:assert/strict";
import {
  IOS_ANSWER_MARGIN_MS,
  IOS_REQUEST_BUDGET_MS,
} from "../../server/features/device-bridges/protocol/ios-budgets.js";
import { iosChannels } from "../../server/features/device-bridges/client/ios/ios-channels.js";
import { IOS_REQUESTS } from "../../server/features/device-bridges/client/ios/ios.js";
import { OP_TIMEOUTS } from "../../server/features/device-bridges/client/ios/simulator-ops.js";
import { START_WAIT_MS } from "../../server/features/device-bridges/client/ios/wda-runner.js";
import { IOS_REQUEST_MS } from "../../server/features/devices/simulator-source.js";

// The time a bridge takes for a simulator request (protocol/ios-budgets.js): the
// bridge answers every request within its budget, and AgentPier waits that long
// and a margin, so AgentPier never gives up on an answer that is still to come.
test("AgentPier waits for each request its budget on the bridge and a margin", () => {
  assert.deepEqual(
    Object.keys(IOS_REQUEST_BUDGET_MS).sort(),
    IOS_REQUESTS.map((type) => type.slice(4)).sort(),
  );
  assert.deepEqual(
    Object.keys(IOS_REQUEST_MS).sort(),
    Object.keys(IOS_REQUEST_BUDGET_MS).sort(),
  );
  assert.ok(IOS_ANSWER_MARGIN_MS >= 10_000);
  for (const [op, budget] of Object.entries(IOS_REQUEST_BUDGET_MS))
    assert.equal(IOS_REQUEST_MS[op], budget + IOS_ANSWER_MARGIN_MS, op);
});

test("each lifecycle budget covers the simctl calls it is made of", () => {
  const { short } = OP_TIMEOUTS;
  // A read of the list (tracker.refresh) is one short simctl call.
  const composed = {
    create: OP_TIMEOUTS.create + short,
    boot: short + OP_TIMEOUTS.boot + short,
    shutdown: short + OP_TIMEOUTS.shutdown + short,
    erase: short + OP_TIMEOUTS.shutdown + short + OP_TIMEOUTS.erase + short,
    delete: short + OP_TIMEOUTS.shutdown + OP_TIMEOUTS.delete + short,
    launch: OP_TIMEOUTS.launch + 2 * short,
    install: OP_TIMEOUTS.install + 2 * short,
  };
  for (const [op, ms] of Object.entries(composed))
    assert.ok(
      IOS_REQUEST_BUDGET_MS[op] >= ms,
      `${op}: ${IOS_REQUEST_BUDGET_MS[op]} < ${ms}`,
    );
});

test("a screen request waits for a starting runner at most half its budget", () => {
  for (const op of ["ui.screen", "ui.tap", "ui.swipe", "ui.type", "ui.key"])
    assert.ok(START_WAIT_MS * 2 <= IOS_REQUEST_BUDGET_MS[op], op);
  // A new simulator's first boot on a slow Mac takes minutes.
  assert.ok(OP_TIMEOUTS.boot >= 300_000);
});

test("a request still at work when its budget is up answers DEVICE_BRIDGE_TIMEOUT", async () => {
  const { messages } = iosChannels({
    ops: { create: () => new Promise(() => {}) },
    tracker: { get: () => null, refresh: async () => [] },
    created: { has: () => false },
    appsAllowed: () => false,
    budgets: { ...IOS_REQUEST_BUDGET_MS, create: 30 },
  });
  const started = Date.now();
  await assert.rejects(
    messages["ios.create"]({
      name: "Shop",
      deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
      runtime: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
    }),
    { code: "DEVICE_BRIDGE_TIMEOUT" },
  );
  assert.ok(Date.now() - started < 1000);
});

test("AgentPier waits for an iPhone's tree as long as the bridge may take for it", async () => {
  const { IPHONE_CHANNEL_MS } =
    await import("../../server/features/devices/iphone-source.js");
  const { START_WAIT_MS } =
    await import("../../server/features/device-bridges/client/ios/wda-runner.js");
  const { CALL_MS } =
    await import("../../server/features/device-bridges/client/ios/wda-client.js");
  // A runner that starts within its wait, then WDA's tree (5 to 15 s on a real
  // iPhone) within its own limit of two calls.
  assert.ok(IPHONE_CHANNEL_MS.source >= START_WAIT_MS + 2 * CALL_MS);
  assert.ok(IPHONE_CHANNEL_MS.source >= 15_000);
});
