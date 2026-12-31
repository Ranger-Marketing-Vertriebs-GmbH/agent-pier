const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** How far back the pace looks. */
const LOOKBACK = 72 * HOUR;
/** Reset times this close together belong to the same window. */
const SAME_WINDOW = 10 * MINUTE;
const MIN_READINGS = 3;

// A session window (hours) is judged sooner than a week or a window of unknown length.
const minSpan = (windowMinutes) =>
  windowMinutes && windowMinutes < 24 * 60 ? 30 * MINUTE : 6 * HOUR;

/**
 * Whether `limit` lasts until its reset at the pace of its current window: the use
 * between the oldest and the newest of `readings` in the last 72 h. "unknown" for a
 * used-up limit, one without a reset time, and too few or too close readings.
 */
export function forecast({ limit, readings, now }) {
  const unknown = { state: "unknown" };
  const { windowMinutes, usedPercent, resetsAt } = limit;
  if (resetsAt === null || usedPercent >= 100) return unknown;
  const current = readings
    .filter(
      (reading) =>
        reading.resetsAt !== null &&
        Math.abs(reading.resetsAt - resetsAt) <= SAME_WINDOW &&
        reading.at >= now - LOOKBACK &&
        reading.at <= now,
    )
    .sort((a, b) => a.at - b.at);
  if (current.length < MIN_READINGS) return unknown;
  const oldest = current[0];
  const newest = current.at(-1);
  const span = newest.at - oldest.at;
  if (span < minSpan(windowMinutes)) return unknown;
  const used = newest.usedPercent - oldest.usedPercent;
  if (used <= 0) return { state: "lasts" };
  const at = Math.round(newest.at + ((100 - usedPercent) * span) / used);
  if (at >= resetsAt) return { state: "lasts" };
  // The last reading is too old: by its pace the limit would be used up already.
  return at <= now ? unknown : { state: "runsOut", at };
}
