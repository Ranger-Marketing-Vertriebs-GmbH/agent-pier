// A pipeline schedule in words (server/features/pipelines/run-schedules.js): its route,
// when it runs, its state and the dates of its runs. Dates are in the host's time zone,
// like the schedule's own time of day.
import { locale } from "../../lib/i18n/index.js";
import { pipelineSchedulesCopy as copy } from "../../lib/i18n/messages/pipeline-schedules.js";

/** The route of a project's schedules, or of one of them. */
export function schedulesPath(projectId, scheduleId) {
  const base = `/pipeline-schedules/${encodeURIComponent(projectId)}`;
  return scheduleId ? `${base}/${encodeURIComponent(scheduleId)}` : base;
}

/** The body Edit, Pause and Resume send: the server replaces the whole schedule. */
export const scheduleBody = ({ pipelineId, task, when, paused }, patch = {}) => ({
  pipelineId,
  task,
  when,
  paused,
  ...patch,
});

/** The name of weekday 1 (Monday) to 7 (Sunday). */
export const weekdayName = (weekday) =>
  new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    // 1 January 2024 was a Monday.
    Date.UTC(2024, 0, weekday),
  );

/** "Daily at 7:00 AM", in the interface language. */
export function whenText({ repeat, time, weekday }) {
  const [hours, minutes] = time.split(":").map(Number);
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(Date.UTC(2024, 0, 1, hours, minutes));
  return repeat === "weekly"
    ? copy.weeklyAt(weekdayName(weekday), clock)
    : copy[repeat === "weekdays" ? "weekdaysAt" : "dailyAt"](clock);
}

/** A due time or the time of a run, in the host's time zone. */
export const scheduleTime = (at, timeZone) =>
  new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  }).format(at);

/** Paused first: a paused schedule starts nothing, so its last error is not current. */
export const scheduleState = (schedule) =>
  schedule.paused ? "paused" : schedule.error ? "failing" : "active";
const tones = { paused: "warning", failing: "error", active: "neutral" };
export const scheduleTone = (schedule) => tones[scheduleState(schedule)];
