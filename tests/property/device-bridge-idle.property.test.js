import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { check } from "../helpers/property.js";
import { bridgeIdle } from "../../server/features/device-bridges/bridge-idle.js";

const device = fc.record({
  held: fc.boolean(),
  viewers: fc.nat({ max: 3 }),
  pending: fc.nat({ max: 3 }),
  current: fc.boolean(),
  helper: fc.boolean(),
  lastUse: fc.option(fc.nat({ max: 10_000_000 }), { nil: null }),
});
const active = (d) => d.held || d.viewers > 0 || d.pending > 0 || d.current || d.helper;

test("any held, viewed, pending, current or helper device makes it busy", () => {
  check(
    fc.property(fc.array(device, { maxLength: 6 }), fc.nat(), (devices, now) => {
      if (devices.some(active)) assert.equal(bridgeIdle({ devices, now }), false);
    }),
  );
});

test("a bridge is never idle within busyMs of a use", () => {
  check(
    fc.property(
      fc.array(device, { minLength: 1, maxLength: 6 }),
      fc.nat({ max: 20_000_000 }),
      fc.integer({ min: 1, max: 1_000_000 }),
      (devices, now, busyMs) => {
        const idle = bridgeIdle({ devices, now, busyMs });
        const recent = devices.some(
          (d) => d.lastUse !== null && now - d.lastUse < busyMs,
        );
        if (recent || devices.some(active)) assert.equal(idle, false);
        else assert.equal(idle, true);
      },
    ),
  );
});
