// When a pipeline schedule is due. Pure functions over the host's local time: a time of
// day on every day, on weekdays or on one weekday. Each calendar day has at most one
// occurrence, whatever the clock does: a time the start of daylight saving skips runs
// at the shifted hour, and a time its end repeats counts once, the first time (that is
// how `new Date(y, m, d, h, min)` reads both).

const DAY_MS = 24 * 60 * 60 * 1000;
export const SCHEDULE_REPEATS = ["daily", "weekdays", "weekly"];
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** A checked `{ repeat, time, weekday? }` (1 Monday … 7 Sunday, weekly only), or null. */
export function scheduleWhen(value) {
  if (!value || typeof value !== "object" || !SCHEDULE_REPEATS.includes(value.repeat))
    return null;
  const { repeat, time, weekday } = value;
  if (typeof time !== "string" || !TIME.test(time)) return null;
  if (repeat !== "weekly") return { repeat, time };
  if (!Number.isInteger(weekday) || weekday < 1 || weekday > 7) return null;
  return { repeat, time, weekday };
}

const two = (number) => String(number).padStart(2, "0");

// The occurrence on the local calendar day `offset` days from `now`, or null.
function occurrence(when, now, offset) {
  const today = new Date(now);
  // Noon: no zone skips it, so the offset always lands on the day meant.
  const day = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() + offset,
    12,
  );
  const weekday = day.getDay() || 7;
  if (when.repeat === "weekdays" && weekday > 5) return null;
  if (when.repeat === "weekly" && weekday !== when.weekday) return null;
  const [year, month, date] = [day.getFullYear(), day.getMonth(), day.getDate()];
  const [hours, minutes] = when.time.split(":").map(Number);
  return {
    at: new Date(year, month, date, hours, minutes).getTime(),
    day: `${year}-${two(month + 1)}-${two(date)}`,
  };
}

/**
 * Whether an occurrence still counts for a schedule: after `countFrom` (the last due
 * time it handled, or its last change) and on a later calendar day than `lastDay`, so
 * a changed time zone never runs one day's time twice.
 */
const counts = (found, { countFrom, lastDay }) =>
  found.at > countFrom && (!lastDay || found.day > lastDay);

/**
 * The due time to handle now as `{ at, day }`, or null. Of several missed ones only the
 * latest: a host that was off for a week catches up one run.
 */
export function dueOccurrence(when, state, now) {
  for (let offset = 0; offset >= -8; offset -= 1) {
    const found = occurrence(when, now, offset);
    if (found && found.at <= now) return counts(found, state) ? found : null;
  }
  return null;
}

/** The next due time after `now` as a timestamp. */
export function nextOccurrence(when, state, now) {
  // Two weeks and a day: a weekly schedule whose next day already counted.
  for (let offset = 0; offset <= 15; offset += 1) {
    const found = occurrence(when, now, offset);
    if (found && found.at > now && counts(found, state)) return found.at;
  }
  return null;
}

/**
 * Whether the clock was turned back by more than a day since `countFrom` was recorded:
 * it was wrong before, and waiting for it would leave the schedule silent. A smaller
 * step back is waited out, so the same due time never runs twice.
 */
export const clockTurnedBack = ({ countFrom }, now) => countFrom > now + DAY_MS;
