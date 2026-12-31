import { spawn } from "node:child_process";

const TIMEOUT = 30_000;
const KILL_DELAY = 1500;
const OUTPUT_LIMIT = 1024 * 1024;
const WINDOW_MINUTES = { session: 300, week: 10_080 };
const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const LIMIT = /^\s*Current (session|week)(?: \(([^)]+)\))?: (\d+(?:\.\d+)?)% used\b(.*)$/;
// "4:30pm", "Jan 1 at 4pm" or "Jan 1, 2027 at 4pm", each with an optional "(zone)".
const RESET =
  /\bresets (?:([a-z]{3})[a-z]* (\d{1,2})(?:, (\d{4}))?(?: at|,) )?(\d{1,2})(?::([0-5]\d))? ?([ap])m(?: \(([^)]+)\))?\s*$/i;

/** The wall clock of `time` in `zone` (the host's when undefined), as if it were UTC. */
function wallClock(time, zone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      calendar: "gregory",
      numberingSystem: "latn",
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(time)
      .map(({ type, value }) => [type, Number(value)]),
  );
  return Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
}

/** The time at which clocks in `zone` show `wall`. */
function fromWallClock(wall, zone) {
  const guess = wall - (wallClock(wall, zone) - wall);
  // Once more with the offset at the guess: it differs near a clock change.
  return wall - (wallClock(guess, zone) - guess);
}

function resetTime(text, now) {
  const match = RESET.exec(text);
  if (!match) return null;
  const [, monthName, day, year, hour, minute = 0, half, zone] = match;
  if (hour < 1 || hour > 12) return null;
  const hours = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  try {
    const today = new Date(wallClock(now, zone));
    const at = (y, m, d) => fromWallClock(Date.UTC(y, m, d, hours, Number(minute)), zone);
    if (!monthName) {
      const date = [today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()];
      const next = at(...date);
      return next > now ? next : at(date[0], date[1], date[2] + 1);
    }
    const month = MONTHS.indexOf(monthName.toLowerCase());
    if (month < 0) return null;
    if (year) return at(Number(year), month, Number(day));
    // Without a year the closest date is meant: in December, January is next year's.
    return [-1, 0, 1]
      .map((offset) => at(today.getUTCFullYear() + offset, month, Number(day)))
      .reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
  } catch (error) {
    // Intl does not know the zone.
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/**
 * The plan limits in the text `/usage` prints. A line in another wording is skipped, a
 * limit whose reset has passed is left out, and one whose reset time cannot be read
 * has `resetsAt: null`.
 */
export function parseClaudeUsage(text, now) {
  const limits = [];
  for (const line of text.split("\n")) {
    const match = LIMIT.exec(line);
    if (!match) continue;
    const [, kind, scope, percent, rest] = match;
    const model = scope && scope !== "all models" ? scope : null;
    const resetsAt = resetTime(rest, now);
    if (resetsAt !== null && resetsAt <= now) continue;
    limits.push({
      id: model ? `${kind}:${model.toLowerCase().replaceAll(" ", "-")}` : kind,
      kind,
      model,
      windowMinutes: WINDOW_MINUTES[kind],
      usedPercent: Number(percent),
      resetsAt,
    });
  }
  return limits;
}

/**
 * The JSON answer of `claude -p /usage`, which takes no model turn. The CLI runs in its
 * own process group; an abort or the timeout ends it, and the promise settles once it
 * is gone. Errors never carry its output.
 */
export async function requestClaudeUsage(
  { command, args = [], env, cwd, signal },
  timeout = TIMEOUT,
) {
  signal?.throwIfAborted();
  const output = await new Promise((resolve, reject) => {
    const child = spawn(
      command,
      [
        ...args,
        "-p",
        "/usage",
        "--output-format",
        "json",
        "--no-session-persistence",
        "--strict-mcp-config",
        "--settings",
        '{"disableAllHooks":true}',
      ],
      { cwd, env, stdio: ["ignore", "pipe", "ignore"], detached: true },
    );
    let text = "",
      failure = null,
      killTimer;
    const kill = (name) => {
      try {
        process.kill(-child.pid, name);
      } catch {}
    };
    // SIGTERM first: the CLI may be storing a refreshed login.
    const stop = (error) => {
      if (failure) return;
      failure = error;
      kill("SIGTERM");
      killTimer = setTimeout(() => kill("SIGKILL"), KILL_DELAY);
    };
    const abort = () => stop(signal.reason);
    const timer = setTimeout(
      () => stop(new Error("Claude Code took too long to report its plan limits")),
      timeout,
    );
    signal?.addEventListener("abort", abort, { once: true });
    const finish = () => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener("abort", abort);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      text += chunk;
      if (text.length > OUTPUT_LIMIT)
        stop(new Error("Claude Code printed too much for a plan limits answer"));
    });
    child.on("error", () => {
      finish();
      reject(new Error("Claude Code could not be started to read its plan limits"));
    });
    child.on("close", (code) => {
      finish();
      if (failure) reject(failure);
      else if (code !== 0)
        reject(new Error("Claude Code failed to report its plan limits"));
      else resolve(text);
    });
  });
  let answer = null;
  try {
    answer = JSON.parse(output);
  } catch {}
  if (!answer || answer.is_error)
    throw new Error("Claude Code reported no plan limits answer");
  return answer;
}

/** The account's plan limits (`driver.planLimits.read`). */
export async function read({ now, ...options }) {
  const { result } = await requestClaudeUsage(options);
  return typeof result === "string" ? parseClaudeUsage(result, now) : [];
}
