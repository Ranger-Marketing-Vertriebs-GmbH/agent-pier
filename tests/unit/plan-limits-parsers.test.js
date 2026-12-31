import test from "node:test";
import assert from "node:assert/strict";
import { parseClaudeUsage } from "../../server/features/clis/claude/plan-limits.js";
import { normalizeCodexLimits } from "../../server/features/clis/codex/plan-limits.js";

const now = Date.parse("2026-12-31T12:00:00Z");
const text = `You are currently using your subscription to power your Claude Code usage

Current week (all models): 77% used · day 6 of 7 · resets Jan 1, 2027 at 4pm (Europe/Berlin)
Current week (Fable): 100% used · resets Jan 1, 2027 at 4pm (Europe/Berlin)

Last 24h · 2989 requests · 5 sessions
  97%  Review sessions active over many hours`;

const claudeReset = (reset, at = now) =>
  parseClaudeUsage(`Current week (all models): 5% used · resets ${reset}`, at)[0]
    ?.resetsAt;

test("Claude's weekly limits are read, its usage tips are not", () => {
  const resetsAt = Date.parse("2027-01-01T15:00:00Z");
  assert.deepEqual(parseClaudeUsage(text, now), [
    {
      id: "week",
      kind: "week",
      model: null,
      windowMinutes: 10080,
      usedPercent: 77,
      resetsAt,
    },
    {
      id: "week:fable",
      kind: "week",
      model: "Fable",
      windowMinutes: 10080,
      usedPercent: 100,
      resetsAt,
    },
  ]);
});

test("a session limit without a date resets at the next such time", () => {
  assert.deepEqual(
    parseClaudeUsage("Current session: 12% used · resets 4:30pm (Europe/Berlin)", now),
    [
      {
        id: "session",
        kind: "session",
        model: null,
        windowMinutes: 300,
        usedPercent: 12,
        resetsAt: Date.parse("2026-12-31T15:30:00Z"),
      },
    ],
  );
});

test("a time that has passed today is tomorrow's, in the zone of the answer", () => {
  assert.equal(claudeReset("1am (Europe/Berlin)"), Date.parse("2027-01-01T00:00:00Z"));
  // 12:00 UTC is already January 1 in Kiritimati (UTC+14).
  assert.equal(
    claudeReset("3am (Pacific/Kiritimati)"),
    Date.parse("2026-12-31T13:00:00Z"),
  );
});

test("a date without a year is the one closest to now", () => {
  const expected = Date.parse("2027-01-01T15:00:00Z");
  assert.equal(claudeReset("Jan 1 at 4pm (Europe/Berlin)"), expected);
  assert.equal(claudeReset("Jan 1, 4:00pm (Europe/Berlin)"), expected);
  // One hour ago, not in a year.
  assert.deepEqual(
    parseClaudeUsage(
      "Current week (all models): 5% used · resets Dec 31 at 12pm (Europe/Berlin)",
      now,
    ),
    [],
  );
});

test("noon, midnight and daylight saving time are converted", () => {
  assert.equal(claudeReset("Jan 2, 2027 at 12am (UTC)"), Date.parse("2027-01-02"));
  assert.equal(
    claudeReset("Jan 2, 2027 at 12:15pm (UTC)"),
    Date.parse("2027-01-02T12:15Z"),
  );
  // Berlin leaves UTC+1 for UTC+2 at 2am on March 28, 2027.
  const march = Date.parse("2027-03-27T12:00:00Z");
  assert.equal(
    claudeReset("Mar 28, 2027 at 1am (Europe/Berlin)", march),
    Date.parse("2027-03-28T00:00:00Z"),
  );
  assert.equal(
    claudeReset("Mar 28, 2027 at 4am (Europe/Berlin)", march),
    Date.parse("2027-03-28T02:00:00Z"),
  );
});

test("a Claude limit whose reset is past is left out", () => {
  assert.deepEqual(parseClaudeUsage(text, Date.parse("2027-01-01T15:00:00Z")), []);
});

test("an unreadable reset time keeps the percentage", () => {
  const [limit] = parseClaudeUsage("Current session: 5% used · resets soon", now);
  assert.equal(limit.usedPercent, 5);
  assert.equal(limit.resetsAt, null);
  for (const reset of ["4pm (Nowhere/City)", "Foo 1 at 4pm (UTC)", "13:75pm (UTC)"])
    assert.equal(claudeReset(reset), null, reset);
  const [bare] = parseClaudeUsage("Current session: 0% used", now);
  assert.equal(bare.usedPercent, 0);
  assert.equal(bare.resetsAt, null);
});

test("unknown wording yields no limits", () => {
  assert.deepEqual(parseClaudeUsage("Usage: three quarters", now), []);
  assert.deepEqual(parseClaudeUsage("", now), []);
});

test("Codex windows come from every limit id, without credits or account ids", () => {
  const primary = { usedPercent: 1, windowDurationMins: 10080, resetsAt: 1799200811 };
  const result = {
    accountId: "private",
    rateLimits: {
      limitId: "codex",
      primary,
      secondary: null,
      credits: { balance: "5" },
    },
    rateLimitsByLimitId: {
      codex: { limitId: "codex", limitName: null, primary, secondary: null },
    },
  };
  const week = {
    id: "codex:10080",
    kind: "week",
    model: null,
    windowMinutes: 10080,
    usedPercent: 1,
    resetsAt: 1799200811000,
  };
  assert.deepEqual(normalizeCodexLimits(result, now), [week]);
  // Without the map the plain answer is read.
  assert.deepEqual(normalizeCodexLimits({ rateLimits: result.rateLimits }, now), [week]);

  result.rateLimitsByLimitId.spark = {
    limitId: "spark",
    limitName: "Spark",
    primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: null },
    secondary: { usedPercent: 2.5, windowDurationMins: 60, resetsAt: 1799200811 },
  };
  assert.deepEqual(normalizeCodexLimits(result, now), [
    week,
    {
      id: "spark:300",
      kind: "session",
      model: "Spark",
      windowMinutes: 300,
      usedPercent: 40,
      resetsAt: null,
    },
    {
      id: "spark:60",
      kind: "other",
      model: "Spark",
      windowMinutes: 60,
      usedPercent: 2.5,
      resetsAt: 1799200811000,
    },
  ]);
});

test("Codex windows of unknown length stay apart", () => {
  const window = { usedPercent: 3, windowDurationMins: null, resetsAt: null };
  assert.deepEqual(
    normalizeCodexLimits(
      { rateLimits: { limitId: "codex", primary: window, secondary: window } },
      now,
    ).map(({ id, kind, windowMinutes }) => [id, kind, windowMinutes]),
    [
      ["codex:primary", "other", null],
      ["codex:secondary", "other", null],
    ],
  );
});

test("a past Codex window and an answer without windows yield no limits", () => {
  const primary = { usedPercent: 9, windowDurationMins: 300, resetsAt: now / 1000 };
  assert.deepEqual(normalizeCodexLimits({ rateLimits: { primary } }, now), []);
  assert.deepEqual(normalizeCodexLimits({ rateLimits: { primary: {} } }, now), []);
  assert.deepEqual(normalizeCodexLimits({ rateLimits: null }, now), []);
  assert.deepEqual(normalizeCodexLimits(null, now), []);
});
