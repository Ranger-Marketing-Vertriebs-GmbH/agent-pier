import { stripVTControlCharacters } from "node:util";
import { object, text, tokens } from "../../chat/observability-values.js";
import { MAX_BUCKETS, percent } from "../../chat/rate-limits.js";
import { CodexHistoryClient } from "./history-client.js";

const KINDS = { 300: "session", 10080: "week" };

function planWindow(raw) {
  const value = object(raw);
  const usedPercent = percent(value.usedPercent);
  if (usedPercent === null) return null;
  const seconds = tokens(value.resetsAt);
  return {
    windowMinutes: tokens(value.windowDurationMins) || null,
    usedPercent,
    resetsAt: seconds === null ? null : tokens(seconds * 1000),
  };
}

/**
 * The plan limits in an `account/rateLimits/read` answer: the windows of every limit id,
 * without those whose reset has passed. Credits and account ids are never taken over.
 */
export function normalizeCodexLimits(result, now) {
  const byId = Object.entries(object(result?.rateLimitsByLimitId));
  const entries = byId.length ? byId : [["codex", result?.rateLimits]];
  return entries.slice(0, MAX_BUCKETS).flatMap(([key, raw]) => {
    const entry = object(raw);
    const limitId = text(entry.limitId, 120) || text(key, 120);
    const primary = planWindow(entry.primary);
    const secondary = planWindow(entry.secondary);
    const sameLength =
      primary && secondary && primary.windowMinutes === secondary.windowMinutes;
    return Object.entries({ primary, secondary })
      .filter(
        ([, window]) => window && !(window.resetsAt !== null && window.resetsAt <= now),
      )
      .map(([slot, window]) => ({
        id: `${limitId}:${window.windowMinutes ?? "unknown"}${sameLength ? `:${slot}` : ""}`,
        kind: KINDS[window.windowMinutes] ?? "other",
        model: text(entry.limitName, 120) || null,
        ...window,
      }));
  });
}

/** Whether `codex login status` names a ChatGPT login, not a key (`planLimits.planLogin`). */
export const planLogin = (stdout, stderr) =>
  /^Logged in using ChatGPT\s*$/m.test(
    stripVTControlCharacters(`${stdout || ""}\n${stderr || ""}`),
  );

/**
 * The account's plan limits (`driver.planLimits.read`), from an app-server of its own.
 * The client allows 15 s for the start and 15 s for the answer. The promise settles once
 * the app-server is gone, at most 2 s after its end was asked for. The client's own
 * errors speak of the chat history, so a failure is named anew.
 */
export async function read({ command, args = [], env, cwd, signal, now }) {
  signal?.throwIfAborted();
  const client = new CodexHistoryClient(command, env, cwd, args);
  const abort = () => void client.close();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    return normalizeCodexLimits(await client.request("account/rateLimits/read"), now);
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(
      error.status === 504
        ? "Codex took too long to report its plan limits"
        : "Codex failed to report its plan limits",
    );
  } finally {
    signal?.removeEventListener("abort", abort);
    await client.close();
  }
}
