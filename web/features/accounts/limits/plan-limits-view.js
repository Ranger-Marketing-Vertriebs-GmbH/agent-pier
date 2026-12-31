// What the plan limits of GET /api/accounts/limits read like, on the start page and in
// an account's detail (tests/unit/plan-limits-view.test.js). Times are epoch ms.
import { cliDefinition, isCodingCli } from "../../../../server/features/clis/catalog.js";
import { formatNumber, locale as currentLocale } from "../../../lib/i18n/index.js";
import { planLimitsCopy as copy } from "../../../lib/i18n/messages/plan-limits.js";
import { names } from "../../../lib/providers.js";
import { localName } from "../../../lib/server-names.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Twice the server's sampling interval: older values are never shown as current. */
export const OLD_AFTER_MS = 30 * MINUTE;

/** An answer of the route or the topic with an account list, else null. */
export const usablePlanLimits = (data) => (Array.isArray(data?.accounts) ? data : null);

/** "Claude Code · Work"; a local account's generated name already holds its CLI. */
export const limitAccountName = (account) =>
  account.nameKey ? localName(account) : `${names[account.tool]} · ${account.name}`;

/** Whether the server reads limits for `account`: a native sign-in of a CLI with any. */
export const canHavePlanLimits = (account) =>
  isCodingCli(account.tool) &&
  cliDefinition(account.tool).capabilities.planLimits &&
  !account.provider &&
  !account.internal &&
  !account.hasSecret;

const midnight = (value) => new Date(value).setHours(0, 0, 0, 0);

// "4:00 PM today", "Fri 4:00 PM", and with its date from a week ahead on. The weekday
// is formatted alone: German abbreviates it differently beside a date ("Fr", "Fr.,").
function timeText(value, now, locale) {
  const date = new Date(value);
  const time = date.toLocaleTimeString(locale, { timeStyle: "short" });
  const days = Math.round((midnight(value) - midnight(now)) / DAY);
  if (days === 0) return copy.today(time);
  const weekday = date.toLocaleDateString(locale, { weekday: "short" });
  if (days > 0 && days < 7) return `${weekday} ${time}`;
  const [separator, format] = locale.startsWith("de")
    ? [" ", { day: "2-digit", month: "2-digit" }]
    : [", ", { day: "numeric", month: "short" }];
  return `${weekday}${separator}${date.toLocaleDateString(locale, format)} ${time}`;
}

function windowLabel({ kind, windowMinutes }) {
  if (kind === "session") return copy.session;
  if (kind === "week") return copy.week;
  if (!windowMinutes) return copy.otherWindow;
  const days = windowMinutes / (24 * 60);
  if (Number.isInteger(days)) return copy.days(days);
  const hours = windowMinutes / 60;
  return copy.hours(formatNumber(hours, { maximumFractionDigits: 1 }), hours);
}

/**
 * One limit as `{ label, percent, tone, note }`. The percentage is whole, and 100 only
 * for a used-up limit; the note says until when the plan lasts if it runs out before
 * its reset, else when it resets, and is empty when neither is known.
 */
export function limitRow(limit, now, locale = currentLocale) {
  const used = Math.min(100, Math.max(0, limit.usedPercent));
  const percent = used >= 100 ? 100 : Math.min(99, Math.round(used));
  const { state, at } = limit.forecast ?? {};
  const runsOut = state === "runsOut" && at > now;
  return {
    label: limit.model || windowLabel(limit),
    percent,
    tone: percent >= 100 ? "error" : percent >= 80 || runsOut ? "warn" : "ok",
    note: runsOut
      ? copy.lastsUntil(timeText(at, now, locale))
      : limit.resetsAt !== null
        ? copy.resets(timeText(limit.resetsAt, now, locale))
        : "",
  };
}

/** When a limit ends, as the server counts it (plan-limits.js). */
const endOf = (limit, checkedAt) =>
  limit.resetsAt ?? checkedAt + (limit.windowMinutes ?? Infinity) * MINUTE;

const currentLimits = ({ limits, checkedAt }, now) =>
  limits.filter((limit) => endOf(limit, checkedAt) > now);

/** The CLI's own name in the id of a Codex limit, "codex" in "codex:10080:primary". */
const nameInId = ({ id }) =>
  /^(.+):(?:\d+|unknown)(?::(?:primary|secondary))?$/.exec(id)?.[1];

/**
 * The account's rows with their limit's `id`, without the limits that have ended. No two
 * read the same: a model with several limits adds each one's window to its name, unnamed
 * limits of one window go by the CLI's name for them, and what is still equal is numbered.
 */
export function accountLimitRows(account, now) {
  const limits = currentLimits(account, now);
  const rows = limits.map((limit) => ({ id: limit.id, ...limitRow(limit, now) }));
  const alike = (label) => limits.filter((_, index) => rows[index].label === label);
  const labels = rows.map(({ label }, index) => {
    const limit = limits[index];
    const same = alike(label);
    if (same.length === 1) return label;
    if (limit.model) return `${label} · ${windowLabel(limit)}`;
    const name = nameInId(limit);
    const names = new Set(same.filter(({ model }) => !model).map(nameInId));
    return name && names.size > 1 ? `${name} · ${label}` : label;
  });
  const taken = new Set();
  return rows.map((row, index) => {
    let label = labels[index];
    for (let number = 2; taken.has(label); number++)
      label = `${labels[index]} (${number})`;
    taken.add(label);
    return { ...row, label };
  });
}

function agoText(at, now) {
  const age = now - at;
  if (age < MINUTE) return copy.justNow;
  const [size, unit] =
    age < HOUR ? [MINUTE, "minute"] : age < DAY ? [HOUR, "hour"] : [DAY, "day"];
  const format = new Intl.RelativeTimeFormat(currentLocale, { style: "short" });
  return format.format(-Math.floor(age / size), unit);
}

/** "Read 4 min. ago" */
export const readAgo = (checkedAt, now) => copy.read(agoText(checkedAt, now));

const isCurrent = ({ state, checkedAt }, now) =>
  state === "ok" && now - checkedAt <= OLD_AFTER_MS;

/** Why an account shows no values, or how old they are; "" while they are current. */
export function accountNotice(account, now) {
  const { state, checkedAt } = account;
  if (state === "signedOut") return copy.signedOut;
  if (!currentLimits(account, now).length)
    return (
      { pending: copy.pending, stale: copy.notRead, unreadable: copy.unreadable }[
        state
      ] ?? copy.noCurrent
    );
  if (isCurrent(account, now)) return "";
  const ago = agoText(checkedAt, now);
  if (state === "stale") return copy.lastReadFailed(ago);
  if (state === "unreadable") return copy.lastUnreadable(ago);
  return copy.read(ago);
}

/** The oldest read behind the values shown without an age of their own, or null. */
export function oldestCurrentRead(accounts, now) {
  const reads = accounts
    .filter((account) => isCurrent(account, now))
    .map(({ checkedAt }) => checkedAt);
  return reads.length ? Math.min(...reads) : null;
}

/** What the accounts take on the start page: `lines` has one per limit and notice. */
export const limitShape = (accounts, now) => ({
  accounts: accounts.length,
  lines: accounts.reduce(
    (sum, account) =>
      sum + currentLimits(account, now).length + (accountNotice(account, now) ? 1 : 0),
    0,
  ),
});

/** How long the view stays right: at most a minute, less when a limit ends sooner. */
export function nextChangeIn(accounts, now) {
  const ends = accounts.flatMap((account) =>
    currentLimits(account, now).map((limit) => endOf(limit, account.checkedAt) - now),
  );
  return Math.min(MINUTE, ...ends);
}
