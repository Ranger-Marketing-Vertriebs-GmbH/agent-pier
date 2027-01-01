import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  clockTurnedBack,
  dueOccurrence,
  nextOccurrence,
} from "../../server/features/pipelines/schedule-times.js";

const HOUR = 3_600_000;
const zones = [
  "UTC",
  "Europe/Berlin",
  "America/New_York",
  "Australia/Lord_Howe", // daylight saving of half an hour
  "America/Santiago", // changes at midnight
  "Asia/Kathmandu",
  "Pacific/Apia",
];
const inZone = (zone, run) => {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
};
const two = (n) => String(n).padStart(2, "0");
const time = fc
  .tuple(fc.integer({ min: 0, max: 23 }), fc.integer({ min: 0, max: 59 }))
  .map(([h, m]) => `${two(h)}:${two(m)}`);
const when = fc.oneof(
  time.map((value) => ({ repeat: "daily", time: value })),
  time.map((value) => ({ repeat: "weekdays", time: value })),
  fc
    .tuple(time, fc.integer({ min: 1, max: 7 }))
    .map(([value, weekday]) => ({ repeat: "weekly", time: value, weekday })),
);
// 2026 to 2028, with every daylight saving change in between.
const instant = fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2028, 0, 1) });
const fits = (rule, weekday) =>
  rule.repeat === "daily" ||
  (rule.repeat === "weekdays" ? weekday <= 5 : weekday === rule.weekday);

/** Runs the schedule over ascending pass times and returns what fired. */
function fire(rule, start, passes) {
  let state = { countFrom: start, lastDay: null };
  const fired = [];
  for (const now of passes) {
    const due = dueOccurrence(rule, state, now);
    if (!due) continue;
    fired.push({ ...due, now });
    state = { countFrom: due.at, lastDay: due.day };
    assert.equal(dueOccurrence(rule, state, now), null, "a pass leaves nothing due");
  }
  return fired;
}

test("an unbroken clock fires every matching calendar day exactly once", () => {
  fc.assert(
    fc.property(fc.constantFrom(...zones), when, instant, (zone, rule, start) =>
      inZone(zone, () => {
        const passes = Array.from({ length: 24 * 21 }, (_, i) => start + (i + 1) * HOUR);
        const fired = fire(rule, start, passes);
        // The calendar says which days to expect; the first and last are cut off.
        const expected = [];
        const from = new Date(start);
        for (let i = 1; i <= 19; i += 1) {
          const day = new Date(
            from.getFullYear(),
            from.getMonth(),
            from.getDate() + i,
            12,
          );
          if (fits(rule, day.getDay() || 7))
            expected.push(
              `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`,
            );
        }
        const days = fired.map((due) => due.day);
        assert.equal(new Set(days).size, days.length, "no day twice");
        for (const day of expected) assert.ok(days.includes(day), day);
        for (const due of fired)
          assert.ok(due.now - due.at < HOUR && due.now >= due.at, "fires on time");
      }),
    ),
    { numRuns: 150 },
  );
});

test("whatever the gaps between passes, each fires at most one due time, in order", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...zones),
      when,
      instant,
      fc.array(fc.integer({ min: 1, max: 20 * 24 * HOUR }), { maxLength: 30 }),
      (zone, rule, start, gaps) =>
        inZone(zone, () => {
          let now = start;
          const fired = fire(
            rule,
            start,
            gaps.map((gap) => (now += gap)),
          );
          fired.forEach((due, i) => {
            assert.ok(due.at > start && due.at <= due.now);
            if (i) assert.ok(due.at > fired[i - 1].at && due.day > fired[i - 1].day);
          });
        }),
    ),
    { numRuns: 300 },
  );
});

test("the next due time is the first instant at which the schedule is due", () => {
  fc.assert(
    fc.property(fc.constantFrom(...zones), when, instant, (zone, rule, now) =>
      inZone(zone, () => {
        const state = { countFrom: now, lastDay: null };
        const next = nextOccurrence(rule, state, now);
        assert.ok(next > now);
        assert.equal(dueOccurrence(rule, state, next - 1), null);
        assert.equal(dueOccurrence(rule, state, next).at, next);
      }),
    ),
    { numRuns: 300 },
  );
});

test("a clock set back never repeats a handled time, and a far one is noticed", () => {
  fc.assert(
    fc.property(
      when,
      instant,
      fc.integer({ min: 1, max: 24 * HOUR }),
      (rule, now, back) => {
        const due = dueOccurrence(rule, { countFrom: 0, lastDay: null }, now);
        const state = { countFrom: due.at, lastDay: due.day };
        for (let at = now - back; at <= now; at += HOUR / 2)
          assert.equal(dueOccurrence(rule, state, at), null);
        assert.equal(clockTurnedBack(state, due.at - back), false);
        assert.equal(clockTurnedBack(state, due.at - back - 24 * HOUR), true);
      },
    ),
    { numRuns: 200 },
  );
});
