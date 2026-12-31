import test from "node:test";
import assert from "node:assert/strict";
import { forecast } from "../../server/features/accounts/plan-forecast.js";

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const now = 100 * HOUR;
const resetsAt = now + 48 * HOUR;
const limit = { windowMinutes: 10080, usedPercent: 80, resetsAt };
const reading = (hoursAgo, usedPercent, reset = resetsAt) => ({
  at: now - hoursAgo * HOUR,
  usedPercent,
  resetsAt: reset,
});
const pace = [reading(20, 60), reading(10, 70), reading(0, 80)];
const unknown = { state: "unknown" };

test("a limit that runs out before its reset names the time", () => {
  assert.deepEqual(forecast({ limit, now, readings: pace }), {
    state: "runsOut",
    at: now + 20 * HOUR,
  });
});

test("a slow pace lasts", () => {
  assert.deepEqual(
    forecast({
      limit,
      now,
      readings: [reading(20, 78), reading(10, 79), reading(0, 80)],
    }),
    { state: "lasts" },
  );
  // No use at all, and a provider that took use back.
  for (const first of [80, 90])
    assert.deepEqual(
      forecast({
        limit,
        now,
        readings: [reading(20, first), reading(10, 80), reading(0, 80)],
      }),
      { state: "lasts" },
    );
});

test("readings of an earlier window do not count", () => {
  const old = resetsAt - 168 * HOUR;
  assert.deepEqual(
    forecast({
      limit,
      now,
      readings: [reading(20, 60, old), reading(10, 70, old), reading(0, 80)],
    }),
    unknown,
  );
});

test("reset times within ten minutes are the same window", () => {
  const drifted = (minutes) =>
    pace.map((entry, index) =>
      index ? entry : { ...entry, resetsAt: resetsAt - minutes * MINUTE },
    );
  assert.equal(forecast({ limit, now, readings: drifted(10) }).state, "runsOut");
  assert.deepEqual(forecast({ limit, now, readings: drifted(11) }), unknown);
});

test("too few readings, or too short a span, give no forecast", () => {
  assert.deepEqual(forecast({ limit, now, readings: [] }), unknown);
  assert.deepEqual(forecast({ limit, now, readings: pace.slice(1) }), unknown);
  const over = (hours, windowMinutes) =>
    forecast({
      limit: { ...limit, windowMinutes },
      now,
      readings: [reading(hours, 60), reading(hours / 2, 70), reading(0, 80)],
    }).state;
  assert.equal(over(5.9, 10080), "unknown");
  assert.equal(over(6, 10080), "runsOut");
  assert.equal(over(0.4, 300), "unknown");
  assert.equal(over(0.5, 300), "runsOut");
  // A window of unknown length is judged as strictly as a week.
  assert.equal(over(5.9, null), "unknown");
});

test("only the last 72 hours set the pace", () => {
  const readings = [reading(73, 0), reading(20, 78), reading(10, 79), reading(0, 80)];
  assert.deepEqual(forecast({ limit, now, readings }), { state: "lasts" });
  assert.deepEqual(
    forecast({ limit, now, readings: [reading(73, 0), reading(72, 1), reading(0, 80)] }),
    unknown,
  );
});

test("no reset time and a used-up limit give no forecast", () => {
  const without = pace.map((entry) => ({ ...entry, resetsAt: null }));
  assert.deepEqual(
    forecast({ limit: { ...limit, resetsAt: null }, now, readings: without }),
    unknown,
  );
  assert.deepEqual(
    forecast({ limit: { ...limit, usedPercent: 100 }, now, readings: pace }),
    unknown,
  );
});

test("old readings never name a time that has passed", () => {
  const later = now + 21 * HOUR;
  assert.deepEqual(forecast({ limit, now: later, readings: pace }), unknown);
  // Until then the time stays the same, however old the last reading is.
  assert.deepEqual(forecast({ limit, now: now + 5 * HOUR, readings: pace }), {
    state: "runsOut",
    at: now + 20 * HOUR,
  });
});
