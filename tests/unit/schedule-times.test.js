import test from "node:test";
import assert from "node:assert/strict";
import {
  dueOccurrence,
  nextOccurrence,
  scheduleWhen,
} from "../../server/features/pipelines/schedule-times.js";

// Node reads a changed TZ at once; the file runs in a process of its own.
process.env.TZ = "Europe/Berlin";
const utc = (text) => Date.parse(text);
const iso = (at) => new Date(at).toISOString();
const daily = (time) => ({ repeat: "daily", time });
const fresh = (countFrom) => ({ countFrom, lastDay: null });

test("only a known repeat with a time of day, and a weekday for weekly, is accepted", () => {
  assert.deepEqual(scheduleWhen({ repeat: "daily", time: "07:00", weekday: 3, x: 1 }), {
    repeat: "daily",
    time: "07:00",
  });
  const weekly = { repeat: "weekly", time: "23:59", weekday: 7 };
  assert.deepEqual(scheduleWhen(weekly), weekly);
  for (const value of [
    null,
    {},
    "0 7 * * *",
    { repeat: "hourly", time: "07:00" },
    { repeat: "daily", time: "7:00" },
    { repeat: "daily", time: "24:00" },
    { repeat: "daily" },
    { repeat: "weekly", time: "07:00" },
    { repeat: "weekly", time: "07:00", weekday: 0 },
    { repeat: "weekly", time: "07:00", weekday: 8 },
    { repeat: "weekly", time: "07:00", weekday: "1" },
  ])
    assert.equal(scheduleWhen(value), null, JSON.stringify(value));
});

test("a time the start of daylight saving skips runs once, an hour later", () => {
  // 28 March 2027: 02:00 becomes 03:00 in Berlin.
  const from = utc("2027-03-27T12:00:00Z");
  const next = nextOccurrence(daily("02:30"), fresh(from), from);
  assert.equal(iso(next), "2027-03-28T01:30:00.000Z"); // 03:30 local
  const due = dueOccurrence(daily("02:30"), fresh(from), next);
  assert.equal(due.day, "2027-03-28");
  const after = { countFrom: due.at, lastDay: due.day };
  assert.equal(dueOccurrence(daily("02:30"), after, next + 6 * 3_600_000), null);
  assert.equal(
    iso(nextOccurrence(daily("02:30"), after, next)),
    "2027-03-29T00:30:00.000Z",
  );
});

test("a time the end of daylight saving repeats runs once, the first time", () => {
  // 31 October 2027: 03:00 becomes 02:00 in Berlin.
  const from = utc("2027-10-30T12:00:00Z");
  const due = dueOccurrence(daily("02:30"), fresh(from), utc("2027-10-31T00:30:00Z"));
  assert.equal(iso(due.at), "2027-10-31T00:30:00.000Z");
  const after = { countFrom: due.at, lastDay: due.day };
  assert.equal(
    dueOccurrence(daily("02:30"), after, utc("2027-10-31T01:30:00Z")),
    null,
    "02:30 a second time",
  );
});

test("weekdays skip the weekend, weekly runs on its day", () => {
  // Friday 1 January 2027, after 07:00.
  const from = utc("2027-01-01T08:00:00Z");
  assert.equal(
    iso(nextOccurrence({ repeat: "weekdays", time: "07:00" }, fresh(from), from)),
    "2027-01-04T06:00:00.000Z",
  );
  assert.equal(
    iso(
      nextOccurrence({ repeat: "weekly", time: "07:00", weekday: 5 }, fresh(from), from),
    ),
    "2027-01-08T06:00:00.000Z",
  );
});

test("a changed time zone never runs one calendar day's time twice", () => {
  const rule = daily("07:00");
  const due = dueOccurrence(
    rule,
    fresh(utc("2027-01-03T12:00:00Z")),
    utc("2027-01-04T06:00:00Z"),
  );
  const state = { countFrom: due.at, lastDay: due.day };
  process.env.TZ = "America/New_York";
  try {
    // 07:00 in New York on the same 4 January.
    assert.equal(dueOccurrence(rule, state, utc("2027-01-04T12:00:00Z")), null);
    assert.equal(
      iso(nextOccurrence(rule, state, utc("2027-01-04T12:00:00Z"))),
      "2027-01-05T12:00:00.000Z",
    );
    process.env.TZ = "Asia/Tokyo";
    assert.equal(
      iso(nextOccurrence(rule, state, due.at)),
      "2027-01-04T22:00:00.000Z",
      "5 January, 07:00 in Tokyo",
    );
  } finally {
    process.env.TZ = "Europe/Berlin";
  }
});
