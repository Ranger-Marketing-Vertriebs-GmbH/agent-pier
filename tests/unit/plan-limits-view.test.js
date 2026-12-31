// How plan limits read on the start page and in an account's detail: labels, tones,
// notes, ages and what is dropped (web/features/accounts/limits/plan-limits-view.js).
import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setLanguage } from "../../web/lib/i18n/index.js";
import {
  OLD_AFTER_MS,
  accountLimitRows,
  accountNotice,
  limitShape,
  limitAccountName,
  limitRow,
  nextChangeIn,
  oldestCurrentRead,
  readAgo,
  usablePlanLimits,
} from "../../web/features/accounts/limits/plan-limits-view.js";
import { normalizeCodexLimits } from "../../server/features/clis/codex/plan-limits.js";
import { topicInfo } from "../../web/lib/live/live-topics.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const at = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
// A Wednesday.
const now = at(14, 12);
const use = (language) => setLanguage(language, { persist: false, document: null });
beforeEach(() => use("en"));

const limit = (extra = {}) => ({
  id: "week",
  kind: "week",
  model: null,
  windowMinutes: 10_080,
  usedPercent: 50,
  resetsAt: at(16, 16),
  forecast: { state: "unknown" },
  ...extra,
});
const account = (extra = {}) => ({
  id: "work",
  name: "Arbeit",
  tool: "claude",
  state: "ok",
  checkedAt: now - 4 * MINUTE,
  limits: [limit()],
  ...extra,
});
const runsOut = { state: "runsOut", at: at(15, 14) };
const labels = (limits, extra) =>
  accountLimitRows(account({ limits, ...extra }), now).map((row) => row.label);

test("the topic answers from the owner's route and is never sampled", () => {
  const info = topicInfo("accounts.limits");
  assert.equal(info.path(info.param), "/accounts/limits");
  assert.deepEqual([info.mode, info.sampled], ["state", false]);
});

test("a row reads its label, whole percent, tone and reset time", () => {
  assert.deepEqual(limitRow(limit(), now, "en-US"), {
    label: "Week",
    percent: 50,
    tone: "ok",
    note: "resets Fri 4:00 PM",
  });
  use("de");
  assert.deepEqual(limitRow(limit(), now, "de-DE"), {
    label: "Woche",
    percent: 50,
    tone: "ok",
    note: "Reset Fr 16:00",
  });
});

test("the tone is error at 100 %, warn from 80 % or when the plan runs out, else ok", () => {
  const tone = (usedPercent, forecast = { state: "unknown" }) =>
    limitRow(limit({ usedPercent, forecast }), now).tone;
  assert.equal(tone(100), "error");
  assert.equal(tone(80), "warn");
  assert.equal(tone(79), "ok");
  assert.equal(tone(79, { state: "lasts" }), "ok");
  assert.equal(tone(20, runsOut), "warn");
});

test("a limit that is not used up never reads 100 %", () => {
  const row = limitRow(limit({ usedPercent: 99.7 }), now);
  assert.deepEqual([row.percent, row.tone], [99, "warn"]);
  assert.equal(limitRow(limit({ usedPercent: 0.4 }), now).percent, 0);
});

test("the note is the forecast when the plan runs out, else the reset, else nothing", () => {
  const note = (extra) => limitRow(limit(extra), now).note;
  assert.equal(note({ forecast: runsOut }), "lasts until about Thu 2:00 PM");
  assert.equal(note({ forecast: { state: "lasts" } }), "resets Fri 4:00 PM");
  assert.equal(note({ resetsAt: null }), "");
  // A forecast whose time has come while the page is open is no longer one.
  const late = limit({ forecast: { state: "runsOut", at: now - 1 } });
  assert.equal(limitRow(late, now).note, "resets Fri 4:00 PM");
  assert.equal(limitRow(late, now).tone, "ok");
  use("de");
  assert.equal(note({ forecast: runsOut }), "reicht bis etwa Do 14:00");
});

test("a time today says so and one a week or more ahead carries its date", () => {
  const note = (resetsAt) => limitRow(limit({ resetsAt }), now).note;
  assert.equal(note(at(14, 16)), "resets 4:00 PM today");
  assert.equal(note(at(20, 9)), "resets Tue 9:00 AM");
  assert.equal(note(at(21, 9)), "resets Wed, Oct 21 9:00 AM");
  const today = limit({ forecast: { state: "runsOut", at: at(14, 16) } });
  assert.equal(limitRow(today, now).note, "lasts until about 4:00 PM today");
  use("de");
  assert.equal(limitRow(today, now).note, "reicht bis etwa heute 16:00");
  assert.equal(note(at(14, 16)), "Reset heute 16:00");
  assert.equal(note(at(21, 9)), "Reset Mi 21.10. 09:00");
});

test("labels name the window or the model; other windows go by their length", () => {
  const session = { id: "s", kind: "session", windowMinutes: 300 };
  const other = (windowMinutes) => limit({ id: "o", kind: "other", windowMinutes });
  assert.deepEqual(labels([limit(session)]), ["5 hours"]);
  assert.deepEqual(labels([limit({ model: "Fable" })]), ["Fable"]);
  assert.deepEqual(labels([other(1440)]), ["1 day"]);
  assert.deepEqual(labels([other(43_200)]), ["30 days"]);
  assert.deepEqual(labels([other(60)]), ["1 hour"]);
  assert.deepEqual(labels([other(90)]), ["1.5 hours"]);
  assert.deepEqual(labels([other(null)]), ["Limit"]);
  use("de");
  assert.deepEqual(labels([limit(session)]), ["5 Stunden"]);
  assert.deepEqual(labels([other(2880)]), ["2 Tage"]);
});

test("two rows of one model add their window; a single one does not", () => {
  const model = (id, kind, name) => limit({ id, kind, model: name });
  assert.deepEqual(
    labels([
      limit(),
      model("a", "session", "Codex"),
      model("b", "week", "Codex"),
      model("c", "week", "Fable"),
    ]),
    ["Week", "Codex · 5 hours", "Codex · Week", "Fable"],
  );
});

// What Codex answers, as the server passes it on.
const codexLabels = (rateLimitsByLimitId) =>
  labels(normalizeCodexLimits({ rateLimitsByLimitId }, now), { tool: "codex" });
const codexWeek = {
  usedPercent: 10,
  windowDurationMins: 10_080,
  resetsAt: at(16, 16) / 1000,
};

test("unnamed Codex limits of the same window go by their limit's id", () => {
  assert.deepEqual(
    codexLabels({
      codex: { primary: { ...codexWeek, windowDurationMins: 300 }, secondary: codexWeek },
      codex_other: { primary: codexWeek },
    }),
    ["5 hours", "codex · Week", "codex_other · Week"],
  );
});

test("equally long windows of one Codex limit are numbered", () => {
  const both = { primary: codexWeek, secondary: codexWeek };
  assert.deepEqual(codexLabels({ codex: both }), ["Week", "Week (2)"]);
  assert.deepEqual(codexLabels({ x: { limitName: "X", ...both } }), [
    "X · Week",
    "X · Week (2)",
  ]);
  assert.deepEqual(codexLabels({ codex: both, other: { primary: codexWeek } }), [
    "codex · Week",
    "codex · Week (2)",
    "other · Week",
  ]);
});

test("no two rows of an account read the same, whatever the CLI names them", () => {
  const model = (id, name) => limit({ id, model: name });
  const read = labels([
    limit({ id: "a" }),
    limit({ id: "b" }),
    model("c", "Week"),
    model("d", "Week (2)"),
    model("e", "X"),
    model("f", "X"),
    model("g", "X · Week"),
  ]);
  assert.equal(new Set(read).size, read.length, read.join(" | "));
});

test("a limit ends with its reset, or with its window when that is unknown", () => {
  const ended = limit({ id: "a", resetsAt: now });
  const window = { resetsAt: null, windowMinutes: 300 };
  const checkedAt = now - 5 * HOUR;
  assert.deepEqual(labels([ended, limit({ id: "b", kind: "session" })]), ["5 hours"]);
  assert.deepEqual(labels([limit(window)], { checkedAt }), []);
  assert.deepEqual(labels([limit(window)], { checkedAt: checkedAt + 1 }), ["Week"]);
  assert.deepEqual(labels([limit({ resetsAt: null, windowMinutes: null })]), ["Week"]);
});

test("the page looks again after a minute or when the next limit ends", () => {
  const next = (limits) => nextChangeIn([account({ limits })], now);
  assert.equal(next([limit()]), MINUTE);
  assert.equal(next([limit(), limit({ resetsAt: now + 20_000 })]), 20_000);
  assert.equal(next([limit({ resetsAt: now })]), MINUTE);
  assert.equal(nextChangeIn([], now), MINUTE);
});

test("a current account needs no notice", () => {
  assert.equal(accountNotice(account(), now), "");
});

test("values that may be old carry their age", () => {
  const notice = (extra) => accountNotice(account(extra), now);
  const checkedAt = now - 3 * HOUR;
  assert.equal(
    notice({ state: "stale", checkedAt }),
    "Last read failed · values from 3 hr. ago",
  );
  assert.equal(
    notice({ state: "unreadable", checkedAt }),
    "The CLI's answer could not be read · values from 3 hr. ago",
  );
  assert.equal(notice({ state: "pending", checkedAt }), "Read 3 hr. ago");
  // Every read succeeded, but the last one is long ago (a computer that slept).
  assert.equal(notice({ checkedAt: now - OLD_AFTER_MS - 1 }), "Read 30 min. ago");
  assert.equal(notice({ checkedAt: now - OLD_AFTER_MS }), "");
  use("de");
  assert.equal(
    notice({ state: "stale", checkedAt }),
    "Letzter Abruf fehlgeschlagen · Stand vor 3 Std.",
  );
  assert.equal(
    notice({ state: "unreadable", checkedAt }),
    "Die Antwort der CLI konnte nicht gelesen werden · Stand vor 3 Std.",
  );
});

test("an account without values says why", () => {
  const notice = (state, extra) =>
    accountNotice(account({ state, checkedAt: null, limits: [], ...extra }), now);
  assert.equal(notice("pending"), "Reading …");
  assert.equal(notice("stale"), "Could not be read");
  assert.equal(notice("signedOut"), "Not signed in");
  assert.equal(notice("unreadable"), "The CLI's answer could not be read");
  // Its only limit has just reset.
  const ended = { checkedAt: now - MINUTE, limits: [limit({ resetsAt: now })] };
  assert.equal(notice("ok", ended), "No current values");
  assert.equal(notice("stale", ended), "Could not be read");
  assert.equal(notice("unreadable", ended), "The CLI's answer could not be read");
});

test("the card's age is the oldest read among the accounts without one of their own", () => {
  const accounts = [
    account({ checkedAt: now - 2 * MINUTE }),
    account({ checkedAt: now - 9 * MINUTE }),
    account({ state: "stale", checkedAt: now - 20 * MINUTE }),
    account({ checkedAt: now - 5 * HOUR }),
    account({ state: "pending", checkedAt: null, limits: [] }),
  ];
  assert.equal(oldestCurrentRead(accounts, now), now - 9 * MINUTE);
  assert.equal(oldestCurrentRead(accounts.slice(2), now), null);
  assert.equal(readAgo(now - 9 * MINUTE, now), "Read 9 min. ago");
  assert.equal(readAgo(now - 20_000, now), "Read just now");
  // The browser's clock may run behind the server's.
  assert.equal(readAgo(now + MINUTE, now), "Read just now");
  assert.equal(readAgo(now - 50 * HOUR, now), "Read 2 days ago");
});

test("accounts are counted apart from their lines, one per limit and notice", () => {
  const accounts = [
    account({ limits: [limit(), limit({ id: "m", model: "Fable" })] }),
    account({ state: "stale", limits: [limit()] }),
    account({ state: "signedOut", limits: [] }),
  ];
  assert.deepEqual(limitShape(accounts, now), { accounts: 3, lines: 5 });
  assert.deepEqual(limitShape([], now), { accounts: 0, lines: 0 });
});

test("an account is named after its CLI; a generated name follows the language", () => {
  assert.equal(limitAccountName(account()), "Claude Code · Arbeit");
  const local = {
    ...account({ tool: "codex", name: "Codex · Lokal" }),
    nameKey: "accounts.localAccountName",
    nameArgs: ["Codex"],
  };
  assert.match(limitAccountName(local), /^Codex · /);
  assert.doesNotMatch(limitAccountName(local), /Codex · Codex/);
});

test("only an answer with an account list counts", () => {
  const view = { refreshing: false, accounts: [] };
  assert.equal(usablePlanLimits(view), view);
  for (const value of [null, undefined, {}, [], { accounts: {} }])
    assert.equal(usablePlanLimits(value), null);
});
