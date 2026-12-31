import { spawn } from "node:child_process";

const TIMEOUT = 30_000;
const KILL_DELAY = 1500;
const EXIT_GRACE = 500;
const OUTPUT_LIMIT = 1024 * 1024;
// How the answer of an account with a plan begins, also when its limits are missing.
const SUBSCRIPTION = /^You are currently using your subscription\b/m;
// Limits are there, whether or not the parser knows their wording.
const LIMIT_TEXT = /\d ?% used\b|^Current (session|week)\b/m;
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

/** The reset time in the rest of a limit line, or null when it cannot be read. */
function resetTime(text, now, windowMinutes) {
  const match = RESET.exec(text);
  if (!match) return null;
  const [, monthName, day, year, hour, minute = 0, half, zone] = match;
  if (hour < 1 || hour > 12) return null;
  const hours = (hour % 12) + (half.toLowerCase() === "p" ? 12 : 0);
  try {
    const today = new Date(wallClock(now, zone));
    const at = (y, m, d) => fromWallClock(Date.UTC(y, m, d, hours, Number(minute)), zone);
    if (!monthName) {
      const [before, current, after] = [-1, 0, 1].map((offset) =>
        at(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + offset),
      );
      const [last, next] = current > now ? [before, current] : [current, after];
      // No window ends later than its own length from now: that reset has just passed.
      return next - now > windowMinutes * 60_000 ? last : next;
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
    const windowMinutes = WINDOW_MINUTES[kind];
    const resetsAt = resetTime(rest, now, windowMinutes);
    if (resetsAt !== null && resetsAt <= now) continue;
    limits.push({
      id: model ? `${kind}:${model.toLowerCase().replaceAll(" ", "-")}` : kind,
      kind,
      model,
      windowMinutes,
      usedPercent: Number(percent),
      resetsAt,
    });
  }
  return limits;
}

/**
 * The result object of `claude -p /usage`, which takes no model turn. The CLI runs in
 * its own process group; an abort or the timeout ends it, and the promise settles once
 * it is gone. Errors never carry its output. An answer that did take a turn is an error
 * with `usedPlan: true`: whoever gets it must not ask again.
 */
export async function requestClaudeUsage(
  { command, args = [], env, cwd, signal },
  timeout = TIMEOUT,
) {
  signal?.throwIfAborted();
  const { text: output, code } = await new Promise((resolve, reject) => {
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
      killTimer,
      exitTimer;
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
      clearTimeout(exitTimer);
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
    // A background child may keep stdout open: the answer is complete without it.
    child.on("exit", () => {
      clearTimeout(timer);
      exitTimer = setTimeout(() => {
        kill("SIGKILL");
        child.stdout.destroy();
      }, EXIT_GRACE);
    });
    child.on("close", (code) => {
      finish();
      kill("SIGKILL");
      if (failure) reject(failure);
      else resolve({ text, code });
    });
  });
  let answer = null;
  try {
    answer = JSON.parse(output);
  } catch {}
  // With `verbose: true` in its settings Claude Code prints every event, the result last.
  if (Array.isArray(answer))
    answer = answer.findLast((entry) => entry?.type === "result");
  if (answer?.num_turns > 0)
    throw Object.assign(new Error("Claude Code took a model turn to answer /usage"), {
      usedPlan: true,
    });
  if (code !== 0) throw new Error("Claude Code failed to report its plan limits");
  if (!answer || typeof answer !== "object" || answer.is_error)
    throw new Error("Claude Code reported no plan limits answer");
  return answer;
}

/** Whether `claude auth status` names a login with a plan (`planLimits.planLogin`). */
export const planLogin = (stdout) => JSON.parse(stdout).authMethod === "claude.ai";

/**
 * The account's plan limits (`driver.planLimits.read`). Offline, Claude Code answers
 * without an error that a subscription is in use, but names no limit: a failed read.
 */
export async function read({ now, ...options }) {
  const { result } = await requestClaudeUsage(options);
  if (typeof result !== "string") return [];
  const limits = parseClaudeUsage(result, now);
  if (!limits.length && SUBSCRIPTION.test(result) && !LIMIT_TEXT.test(result))
    throw new Error("Claude Code could not get its plan limits");
  return limits;
}
