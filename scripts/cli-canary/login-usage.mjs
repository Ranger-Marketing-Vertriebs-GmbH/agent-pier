// How the login check judges numbers: the plan limits AgentPier shows against the CLI's
// own answer, and the token counts of a chat. The problems are our own words; what the
// CLI answered stays in the log.
import { CodexHistoryClient } from "../../server/features/clis/codex/history-client.js";
import { requestClaudeUsage } from "../../server/features/clis/claude/plan-limits.js";

const MINUTE = 60_000;
// Clocks, and the time between the two answers.
const SLACK_MS = 10 * MINUTE;
const SLACK_PERCENT = 3;
const isNumber = (value) => typeof value === "number" && Number.isFinite(value);

/** The CLI's own answer about its plan limits; takes no model turn. */
export async function readRawLimits({ cli, command, args = [], env, cwd, signal }) {
  if (cli === "claude")
    return (await requestClaudeUsage({ command, args, env, cwd, signal })).result;
  const client = new CodexHistoryClient(command, env, cwd, args);
  try {
    return await client.request("account/rateLimits/read");
  } finally {
    await client.close();
  }
}

/** The windows in Claude Code's answer, read more loosely than by AgentPier's parser. */
function claudeWindows(text) {
  return String(text ?? "")
    .split("\n")
    .filter((line) => /%\s*used|^\s*current\b/i.test(line))
    .map((line) => ({
      usedPercent: Number(/(\d+(?:\.\d+)?)\s*%/.exec(line)?.[1] ?? NaN),
      // "resets Jan 1", and whatever it may be called one day.
      resets: /\breset/i.test(line),
      fits: ({ kind, model }) =>
        line.toLowerCase().includes(kind) &&
        (model ? line.includes(model) : !/\((?!all models)/.test(line.split(":")[0])),
    }));
}

/** Every object in Codex's answer that holds a percentage, wherever it is. */
function codexWindows(answer) {
  const found = [];
  const byId = Object.entries(answer?.rateLimitsByLimitId ?? {});
  const visit = (value, limitId) => {
    if (!value || typeof value !== "object") return;
    const key = Object.keys(value).find((name) => /percent/i.test(name));
    if (key)
      found.push({
        usedPercent: value[key],
        resets: isNumber(value.resetsAt),
        resetsAt: isNumber(value.resetsAt) ? value.resetsAt * 1000 : null,
        windowMinutes: value.windowDurationMins,
        fits: (limit) =>
          limit.id.startsWith(`${limitId}:`) &&
          limit.windowMinutes === (value.windowDurationMins ?? null),
      });
    else for (const inner of Object.values(value)) visit(inner, limitId);
  };
  // The single bucket repeats one of these.
  if (byId.length) for (const [id, bucket] of byId) visit(bucket, bucket?.limitId ?? id);
  else visit(answer?.rateLimits, answer?.rateLimits?.limitId ?? "codex");
  return found;
}

/**
 * What is wrong with the `shown` limits of an account with a plan, as a list of our own
 * words; empty when they are complete and plausible. `raw` is the CLI's own answer.
 */
export function limitProblems(cli, shown, raw, now = Date.now()) {
  const problems = [];
  if (!shown.some(({ model }) => model === null)) problems.push("no window of the plan");
  for (const { usedPercent, windowMinutes, resetsAt } of shown) {
    if (!isNumber(usedPercent) || usedPercent < 0 || usedPercent > 100)
      problems.push("a percentage out of range");
    if (!(windowMinutes > 0)) problems.push("a window without a length");
    if (resetsAt === null) continue;
    if (!(resetsAt > now - SLACK_MS)) problems.push("a reset in the past");
    if (resetsAt > now + windowMinutes * MINUTE + SLACK_MS)
      problems.push("a reset beyond its window");
  }
  const windows = (cli === "claude" ? claudeWindows(raw) : codexWindows(raw)).filter(
    // AgentPier leaves out a window that has just ended.
    ({ resetsAt }) => !resetsAt || resetsAt > now,
  );
  if (!windows.length) problems.push("no window in the CLI's answer");
  const left = [...shown];
  for (const window of windows) {
    const index = left.findIndex((limit) => window.fits(limit));
    if (index < 0) {
      problems.push("a window of the CLI that AgentPier does not show");
      continue;
    }
    const [limit] = left.splice(index, 1);
    if (!(Math.abs(limit.usedPercent - window.usedPercent) <= SLACK_PERCENT))
      problems.push("another percentage than the CLI's");
    if (window.resets && limit.resetsAt === null)
      problems.push("a reset time AgentPier does not read");
  }
  if (left.length) problems.push("a window the CLI does not name");
  return [...new Set(problems)];
}

const words = (text) =>
  String(text ?? "")
    .toLowerCase()
    .match(/[a-z]+|\d+/g) ?? [];
const EFFORTS = "none|minimal|low|light|medium|high|xhigh|persistent|max|ultra".split(
  "|",
);

/** Whether the model id of a turn is the one a label of the chat names. */
export function sameModel(label, modelId) {
  const name = words(String(label ?? "").replace(/\(.*?\)/g, "")).filter(
    (word) => !EFFORTS.includes(word),
  );
  const id = words(modelId);
  return (
    name.length > 1 &&
    id.some(
      (_, start) =>
        name.every((word, index) => id[start + index] === word) &&
        // "Opus 5" is not claude-opus-5-5; a date may follow.
        !/^\d{1,2}$/.test(id[start + name.length] ?? ""),
    )
  );
}

/** Whether `current`, as the chat's model control shows it, names both chosen labels. */
export function showsChoice(current, { model, effort }) {
  const shown = words(current);
  const level = words(effort)[0];
  return sameModel(model, current) && (!level || shown.includes(level));
}

/** What is wrong with the numbers of a chat after an answer, as `limitProblems`. */
export function usageProblems({ context, totals } = {}) {
  const problems = [];
  const { usedTokens, limitTokens, remainingPercent } = context ?? {};
  if (!(usedTokens > 0)) problems.push("no context in use");
  if (!(limitTokens > 0)) problems.push("no context window");
  if (usedTokens > limitTokens) problems.push("more context than the window holds");
  if (!isNumber(remainingPercent) || remainingPercent < 0 || remainingPercent > 100)
    problems.push("no share of the context");
  if (!(tokensOf(totals) > 0)) problems.push("no token count");
  return problems;
}

/** All tokens of a conversation, whatever parts its CLI reports. */
export const tokensOf = (totals) =>
  isNumber(totals?.totalTokens)
    ? totals.totalTokens
    : ["inputTokens", "cacheReadTokens", "cacheWriteTokens", "outputTokens"]
        .map((name) => totals?.[name])
        .filter(isNumber)
        .reduce((sum, count) => sum + count, 0);
