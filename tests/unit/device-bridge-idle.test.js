import test from "node:test";
import assert from "node:assert/strict";
import {
  BUSY_MS,
  bridgeIdle,
  bridgeIdleAt,
} from "../../server/features/device-bridges/bridge-idle.js";

const quiet = (extra = {}) => ({
  held: false,
  viewers: 0,
  pending: 0,
  current: false,
  helper: false,
  lastUse: null,
  ...extra,
});

test("a bridge without phones, or whose phones were not used, is idle", () => {
  assert.equal(bridgeIdle({ devices: [], now: 0 }), true);
  assert.equal(bridgeIdle({ devices: [quiet(), quiet()], now: 0 }), true);
});

test("recent use keeps a bridge busy for five minutes after the last use", () => {
  const devices = [quiet({ lastUse: 1000 }), quiet({ lastUse: 5000 })];
  assert.equal(bridgeIdleAt({ devices }), 5000 + BUSY_MS);
  assert.equal(bridgeIdle({ devices, now: 5000 + BUSY_MS - 1 }), false);
  assert.equal(bridgeIdle({ devices, now: 5000 + BUSY_MS }), true);
  assert.equal(bridgeIdle({ devices, now: 6000, busyMs: 1000 }), true);
});

test("a hold, a viewer, a call or a helper session keeps it busy until a change", () => {
  for (const busy of [
    { held: true },
    { viewers: 1 },
    { pending: 2 },
    { current: true },
    { helper: true },
  ]) {
    const devices = [quiet(), quiet(busy)];
    assert.equal(bridgeIdleAt({ devices }), null, JSON.stringify(busy));
    assert.equal(bridgeIdle({ devices, now: Number.MAX_SAFE_INTEGER }), false);
  }
});
