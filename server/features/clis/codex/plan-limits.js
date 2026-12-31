import { CodexHistoryClient } from "./history-client.js";

const KINDS = { 300: "session", 10080: "week" };

/**
 * The plan limits in an `account/rateLimits/read` answer: the windows of every limit id,
 * without those whose reset has passed. Credits and account ids are never taken over.
 */
export function normalizeCodexLimits(result, now) {
  const byId = Object.values(result?.rateLimitsByLimitId ?? {});
  const limits = [];
  for (const entry of byId.length ? byId : [result?.rateLimits])
    for (const slot of ["primary", "secondary"]) {
      const window = entry?.[slot];
      if (!Number.isFinite(window?.usedPercent)) continue;
      const windowMinutes = window.windowDurationMins ?? null;
      const resetsAt = Number.isFinite(window.resetsAt) ? window.resetsAt * 1000 : null;
      if (resetsAt !== null && resetsAt <= now) continue;
      limits.push({
        id: `${entry.limitId ?? "codex"}:${windowMinutes ?? slot}`,
        kind: KINDS[windowMinutes] ?? "other",
        model: entry.limitName ?? null,
        windowMinutes,
        usedPercent: window.usedPercent,
        resetsAt,
      });
    }
  return limits;
}

/**
 * The account's plan limits (`driver.planLimits.read`), from an app-server of its own.
 * The client allows 15 s for the start and 15 s for the answer. The promise settles once
 * the app-server is gone.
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
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
    await client.close();
  }
}
