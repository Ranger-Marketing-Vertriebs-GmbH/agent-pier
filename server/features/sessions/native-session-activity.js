import fs from "node:fs";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { randomBytes } from "node:crypto";
import { readJson } from "../../../vendor/agentbus/core/fsx.js";
import { isLaunchFile, launchFile } from "./session-own-folder.js";

// Activity a CLI reports about itself: hooks (Claude Code), the app-server proxy
// (Codex) or the server's events (OpenCode). "ended" means the CLI said goodbye, so the
// reader falls back to the terminal again.
export const nativeActivityStates = ["working", "idle", "waiting", "ended"];
const events = new Set([
  "SessionStart",
  "UserPromptSubmit",
  "Stop",
  "StopFailure",
  "PermissionRequest",
  "PreToolUse",
  "Elicitation",
  "SessionEnd",
  "turn/started",
  "turn/completed",
  "thread/status/changed",
  "session.status",
  // Not a hook: AgentPier read Claude's interrupt marker in the transcript.
  "Interrupt",
]);
const validId = (id) =>
  typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id);

const validLimit = (limit) =>
  !!limit &&
  typeof limit === "object" &&
  (limit.detail === null ||
    (typeof limit.detail === "string" && limit.detail.length <= 500));

function bindingFiles(file) {
  if (
    typeof file !== "string" ||
    !path.isAbsolute(file) ||
    !isLaunchFile(file, "native-sessions") ||
    !validId(path.basename(file, ".launch.json"))
  )
    throw problem(serverMessages.sessions.invalidNativeBinding);
  return { launch: file, activity: file.replace(/\.launch\.json$/, ".activity.json") };
}

/**
 * A StopFailure that names a rate limit or an exhausted quota (billing_error), with
 * Claude's own text (it names the reset time); null for any other payload.
 */
export function claudeLimitFailure(payload) {
  if (
    payload?.hook_event_name !== "StopFailure" ||
    !["rate_limit", "billing_error"].includes(payload.error)
  )
    return null;
  const detail = [payload.error_details, payload.last_assistant_message].find(
    (value) => typeof value === "string" && value.trim(),
  );
  return { failure: "usage-limit", ...(detail ? { detail: detail.slice(0, 500) } : {}) };
}

/** Map one Claude Code hook payload to an activity, or null when it says nothing new. */
export function claudeHookActivity(payload) {
  const event = payload?.hook_event_name;
  if (event === "SessionStart")
    // Compaction can run inside a turn; it does not mean the CLI went idle.
    return payload.source === "compact" ? null : { state: "idle", event };
  if (event === "UserPromptSubmit") return { state: "working", event };
  if (event === "Stop") {
    const tasks = Array.isArray(payload.background_tasks) ? payload.background_tasks : [];
    const background = tasks.filter(
      (task) => !["completed", "failed", "killed", "stopped"].includes(task?.status),
    ).length;
    return background
      ? { state: "working", event, background: Math.min(background, 1000) }
      : { state: "idle", event };
  }
  if (event === "StopFailure")
    return { state: "idle", event, ...claudeLimitFailure(payload) };
  // An approval of AskUserQuestion is a question to the owner (the inbox lists it so).
  if (event === "PermissionRequest")
    return payload.tool_name === "AskUserQuestion"
      ? { state: "waiting", event, question: true }
      : { state: "waiting", event };
  if (event === "Elicitation") return { state: "waiting", event };
  if (event === "PreToolUse")
    return payload.tool_name === "AskUserQuestion" ? { state: "waiting", event } : null;
  if (event === "SessionEnd") return { state: "ended", event };
  return null;
}

/** Store the latest activity next to the binding receipt; older reports never win. */
export function recordNativeActivity(
  { state, event, background = 0, at = Date.now(), failure, detail, question },
  env = process.env,
) {
  if (!nativeActivityStates.includes(state) || !events.has(event))
    throw Error("Invalid native activity");
  const files = bindingFiles(env.AGENTPIER_NATIVE_BINDING_FILE);
  const launch = readJson(files.launch);
  if (
    launch.token !== env.AGENTPIER_NATIVE_BINDING_TOKEN ||
    path.basename(files.launch) !== `${launch.id}.launch.json`
  )
    throw problem(serverMessages.sessions.invalidNativeBindingKey);
  // Only a turn that ended on the usage limit leaves it on the report.
  const limited =
    failure === "usage-limit" && ["StopFailure", "turn/completed"].includes(event);
  return storeActivity(files, launch, {
    state,
    event,
    background,
    at,
    question: question === true && event === "PermissionRequest",
    ...(limited
      ? { limit: { detail: typeof detail === "string" ? detail.slice(0, 500) : null } }
      : {}),
  });
}

/**
 * End a reported Claude turn the CLI interrupted without a hook (Esc): the
 * server read the interrupt marker in the transcript at `at`. Like a hook, a
 * newer report wins.
 */
export function recordClaudeInterrupt(launchFile, at) {
  const files = bindingFiles(launchFile);
  const launch = readJson(files.launch);
  if (path.basename(files.launch) !== `${launch.id}.launch.json`)
    throw problem(serverMessages.sessions.invalidNativeBinding);
  return storeActivity(files, launch, { state: "idle", event: "Interrupt", at });
}

function storeActivity(files, launch, { state, event, background, at, limit, question }) {
  // Async hooks may finish out of order; the event time decides, not the write.
  const newer = () => {
    try {
      const previous = readJson(files.activity);
      return previous?.token === launch.token && Date.parse(previous.at) > at;
    } catch {
      return false;
    }
  };
  if (newer()) return false;
  const value = {
    id: launch.id,
    accountId: launch.accountId,
    tool: launch.tool,
    token: launch.token,
    state,
    event,
    background: Number.isInteger(background)
      ? Math.max(0, Math.min(background, 1000))
      : 0,
    at: new Date(at).toISOString(),
    ...(question ? { question: true } : {}),
    ...(limit ? { limit } : {}),
  };
  // Write a private temporary file, check again, then rename over the report. Two
  // writers can still both pass the second check within the same few microseconds;
  // the next event (or the terminal fallback) corrects such a report.
  const temporary = path.join(
    path.dirname(files.activity),
    `.tmp-activity-${process.pid}-${randomBytes(4).toString("hex")}`,
  );
  try {
    fs.writeFileSync(temporary, JSON.stringify(value) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    if (newer()) return false;
    fs.renameSync(temporary, files.activity);
    return true;
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** The current launch's own report, or null for older sessions and foreign files. */
export function readNativeActivity(directory, session) {
  try {
    if (!validId(session?.id)) return null;
    const files = bindingFiles(launchFile(directory, session.id));
    if (!fs.existsSync(files.activity)) return null;
    const launch = readJson(files.launch);
    const value = readJson(files.activity);
    const at = Date.parse(value.at);
    if (
      launch.id !== session.id ||
      launch.accountId !== session.accountId ||
      launch.tool !== session.tool ||
      value.id !== launch.id ||
      value.accountId !== launch.accountId ||
      value.tool !== launch.tool ||
      value.token !== launch.token ||
      !nativeActivityStates.includes(value.state) ||
      !events.has(value.event) ||
      !Number.isFinite(at)
    )
      return null;
    return {
      state: value.state,
      event: value.event,
      background: Number.isInteger(value.background) ? value.background : 0,
      at,
      ...(value.question === true && value.event === "PermissionRequest"
        ? { question: true }
        : {}),
      ...(validLimit(value.limit) ? { limit: { detail: value.limit.detail } } : {}),
    };
  } catch {
    return null;
  }
}
