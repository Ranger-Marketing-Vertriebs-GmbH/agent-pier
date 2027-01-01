import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";

// Per-device notification preferences. The server applies them, because it puts the
// payload together: a device never receives a name or a preview it did not ask for.

/** How much a notification says: the event type, plus names, plus a short preview. */
export const pushLevels = ["type", "label", "preview"];

/**
 * The events a device can choose, with their defaults: what needs the owner (a
 * question, an approval, a gate) and what went wrong notify; what only informs is
 * opt-in. `telegram` is not a kind: it covers agent messages that the paired Telegram
 * chat delivers as well.
 */
export const pushEventDefaults = Object.freeze({
  question: true,
  permission: true,
  "session-waiting": true,
  "pipeline-gate": true,
  "agent-approval": true,
  "session-completed": false,
  "session-ended": false,
  "pipeline-completed": false,
  "pipeline-failed": true,
  "agent-checkin": false,
  "agent-routine": false,
  // A reminder is what its person asked to be told, at the time they chose.
  "agent-reminder": true,
  // Later events wait unprocessed until the hour is over: a problem to fix.
  "agent-hook-throttled": true,
  // The owner checks the memory himself, from its page.
  "agent-memory-review-failed": true,
  "session-limited": true,
  "session-resume-failed": true,
  "update-available": false,
  "update-failed": true,
  // The ticket sequence of a project waits for the owner.
  "ticket-needs-owner": true,
  // A label rule of a project cannot read its tickets (rule-monitor.js).
  "ticket-rule-failed": true,
  // A pipeline schedule could not start its run (run-schedules.js).
  "schedule-failed": true,
  // A Craft Anything rebuild waits for an answer or an approval.
  "craft-question": true,
  // A coding session tells its owner something it was asked to (notify tool). Not
  // blocking: like a reminder, quiet hours hold it.
  "session-message": true,
  // A mod tells its owner something, or a start it could not make (mod-host-api.js).
  mod: true,
  telegram: false,
});
export const pushEvents = Object.keys(pushEventDefaults);

/** Delivery problems and system warnings reach every device; they cannot be chosen. */
export const systemKinds = new Set([
  "telegram-revocation",
  "github-token",
  "disk-space",
  "test",
]);

/**
 * The only kinds a mod's `notification.beforeSend` filter may change or suppress: plain
 * information about something that happened and went well, in the owner's own coding
 * work. Never in it: what waits for the owner (`blockingKinds`), system warnings
 * (`systemKinds`), failures, limits and problems, a due reminder, the mods' own
 * notices, a session's end (it also reports a crash or a kill) and everything of the
 * agents (outside the mods' scope; a check-in can say that an agent is blocked). A new
 * push kind is in neither this list nor the "never" list of
 * tests/unit/mod-filterable-kinds.test.js until someone decides. The kind names are the
 * mods' API: renaming one raises the version of the hook point.
 */
export const modFilterableKinds = Object.freeze([
  "session-completed",
  "session-message",
  "pipeline-completed",
  "update-available",
]);

/** Kinds that wait for the owner; quiet hours hold them unless the device lets them through. */
export const blockingKinds = new Set([
  "question",
  "permission",
  "session-waiting",
  "pipeline-gate",
  "agent-approval",
  "ticket-needs-owner",
  "craft-question",
]);

/**
 * Informational kinds that notified by default before defaults 2 (AGENTPIER-298).
 * Stored preferences do not tell a person's choice from a default, so the one-time
 * migration (`migrateInformationalDefaults`) switches each of them off on every device
 * that was there before; switched on again afterwards, a kind stays on.
 */
export const informationalKinds = Object.freeze([
  "session-completed",
  "session-ended",
  "agent-checkin",
  "agent-routine",
  "update-available",
]);

const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function validTimeZone(value) {
  if (typeof value !== "string" || !value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function defaultPreferences(timeZone = null) {
  return {
    level: "type",
    events: { ...pushEventDefaults },
    grouping: true,
    quiet: {
      enabled: false,
      from: "22:00",
      to: "07:00",
      blockingThrough: false,
    },
    timeZone: validTimeZone(timeZone) ? timeZone : null,
  };
}

/**
 * A newly registered device shows names (session, agent, run, CLI tool) but no
 * content; a device stored without a level keeps "type" (normalizePreferences).
 */
export function newDevicePreferences(timeZone = null) {
  return { ...defaultPreferences(timeZone), level: "label" };
}

/**
 * Stored preferences in the current shape. A device registered before preferences
 * existed, or one stored by an older version, gets the defaults for everything it
 * lacks; unknown fields are dropped.
 */
export function normalizePreferences(stored) {
  const base = defaultPreferences();
  if (!stored || typeof stored !== "object") return base;
  const events = { ...base.events };
  for (const key of pushEvents)
    if (typeof stored.events?.[key] === "boolean") events[key] = stored.events[key];
  // Before they had their own switches, a hook's throttle notice and a due reminder
  // were routine results.
  for (const kind of ["agent-hook-throttled", "agent-reminder"])
    if (
      typeof stored.events?.["agent-routine"] === "boolean" &&
      stored.events[kind] === undefined
    )
      events[kind] = stored.events["agent-routine"];
  // Before the split, one switch covered every ended run.
  if (typeof stored.events?.["pipeline-ended"] === "boolean") {
    if (stored.events["pipeline-completed"] === undefined)
      events["pipeline-completed"] = stored.events["pipeline-ended"];
    if (stored.events["pipeline-failed"] === undefined)
      events["pipeline-failed"] = stored.events["pipeline-ended"];
  }
  const quiet = stored.quiet || {};
  return {
    level: pushLevels.includes(stored.level) ? stored.level : base.level,
    events,
    grouping: typeof stored.grouping === "boolean" ? stored.grouping : base.grouping,
    quiet: {
      enabled: typeof quiet.enabled === "boolean" ? quiet.enabled : false,
      from: timePattern.test(quiet.from) ? quiet.from : base.quiet.from,
      to: timePattern.test(quiet.to) ? quiet.to : base.quiet.to,
      blockingThrough:
        typeof quiet.blockingThrough === "boolean" ? quiet.blockingThrough : false,
    },
    timeZone: validTimeZone(stored.timeZone) ? stored.timeZone : null,
  };
}

/**
 * One stored device's preferences under defaults 2: the informational kinds become
 * explicit `false` (an older release reading them back honours that too). The hook
 * throttle and reminder switches, which still followed the routine switch, keep their
 * own value first. Every other field stays as stored. Returns null when nothing changes.
 */
export function migrateInformationalDefaults(stored = {}) {
  // A device stored before preferences existed gets its events written out as well.
  if (stored === null) stored = {};
  if (typeof stored !== "object" || Array.isArray(stored)) return null;
  const events =
    stored.events && typeof stored.events === "object" && !Array.isArray(stored.events)
      ? { ...stored.events }
      : {};
  const current = normalizePreferences(stored).events;
  let changed = false;
  for (const kind of ["agent-hook-throttled", "agent-reminder"])
    if (typeof events[kind] !== "boolean") {
      events[kind] = current[kind];
      changed = true;
    }
  for (const kind of informationalKinds)
    if (events[kind] !== false) {
      events[kind] = false;
      changed = true;
    }
  return changed ? { ...stored, events } : null;
}

const invalid = () => problem(serverMessages.notifications.invalidPreferences);

/** A change from the settings page: every given field must be valid. */
export function updatePreferences(current, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid();
  const next = normalizePreferences(current);
  if (input.level !== undefined) {
    if (!pushLevels.includes(input.level)) throw invalid();
    next.level = input.level;
  }
  if (input.events !== undefined) {
    if (!input.events || typeof input.events !== "object") throw invalid();
    for (const [key, value] of Object.entries(input.events)) {
      if (!pushEvents.includes(key) || typeof value !== "boolean") throw invalid();
      next.events[key] = value;
    }
  }
  if (input.grouping !== undefined) {
    if (typeof input.grouping !== "boolean") throw invalid();
    next.grouping = input.grouping;
  }
  if (input.quiet !== undefined) {
    const quiet = input.quiet;
    if (!quiet || typeof quiet !== "object") throw invalid();
    for (const key of ["enabled", "blockingThrough"])
      if (quiet[key] !== undefined) {
        if (typeof quiet[key] !== "boolean") throw invalid();
        next.quiet[key] = quiet[key];
      }
    for (const key of ["from", "to"])
      if (quiet[key] !== undefined) {
        if (!timePattern.test(quiet[key])) throw invalid();
        next.quiet[key] = quiet[key];
      }
  }
  if (input.timeZone !== undefined) {
    if (input.timeZone !== null && !validTimeZone(input.timeZone)) throw invalid();
    next.timeZone = input.timeZone;
  }
  return next;
}

/** The device-local minute of the day, in its time zone (the host's when unknown). */
export function localMinutes(now, timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(new Date(now));
  const value = (type) => Number(parts.find((part) => part.type === type)?.value);
  return value("hour") * 60 + value("minute");
}

const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Whether the device is inside its quiet hours; a range may run past midnight. */
export function inQuietHours(preferences, now) {
  const { quiet, timeZone } = preferences;
  if (!quiet?.enabled) return false;
  const from = minutes(quiet.from),
    to = minutes(quiet.to);
  if (from === to) return false;
  const at = localMinutes(now, timeZone);
  return from < to ? at >= from && at < to : at >= from || at < to;
}

/** Whether a device wants this event now: its own choice, then its quiet hours. */
export function wantsEvent(preferences, event, now) {
  if (systemKinds.has(event.kind)) return true;
  if (!preferences.events[event.kind]) return false;
  if (event.telegram && !preferences.events.telegram) return false;
  if (!inQuietHours(preferences, now)) return true;
  return blockingKinds.has(event.kind) && preferences.quiet.blockingThrough;
}
