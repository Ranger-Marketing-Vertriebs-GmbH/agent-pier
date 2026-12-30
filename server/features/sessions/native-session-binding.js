import { isMainModule } from "../../lib/is-main-module.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { shellQuote as quote } from "../../lib/launch-serialization.js";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { removeTree, removeTreeSync } from "../../lib/remove-tree.js";
import { problem } from "../../lib/storage.js";
import { providerId } from "../chat/provider-history.js";
import {
  ensureDir,
  readJson,
  writeJsonAtomic,
} from "../../../vendor/agentbus/core/fsx.js";
import { pidStart } from "../../../vendor/agentbus/core/proc.js";
import { isCliVersion } from "../tools/cli-version.js";
import { resolveCodexProcess } from "./native-session-process.js";
import { resolveRuntime } from "./native-session-runtime.js";
import { addGrant } from "../nono/sandbox-grants.js";
import {
  claudeLimitFailure,
  readNativeActivity,
  recordNativeActivity,
} from "./native-session-activity.js";
import { maxReplyText, pushNative } from "../requests/native-push.js";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { ownFolder, sessionFolder } from "./session-own-folder.js";
import {
  activityPath,
  claimNativeSession,
  receiptPath,
  recordNativeSession as writeReceipt,
  validId,
} from "./native-session-receipt.js";

export { claimNativeSession };

const modulePath = fileURLToPath(import.meta.url);
// The binding members of a coding CLI's driver; other tools (shell) have none.
const NO_BINDING = Object.freeze({ idOptional: false });
const bindingOf = (tool) => (isCodingCli(tool) ? cliDriver(tool).binding : NO_BINDING);
/**
 * Writes the launch's receipt (native-session-receipt.js), with the driver's answer
 * to whether a hook of this CLI may report before the CLI names its session.
 */
export function recordNativeSession(data, env = process.env, options = {}) {
  return writeReceipt(data, env, {
    idOptional: (tool) => bindingOf(tool).idOptional,
    ...options,
  });
}
export class NativeSessionBinding {
  /**
   * `serverState(sessionId)`: `{ url, password, pid }` of the session's running
   * OpenCode server, or null (the request broker's NativeCommands). It holds a
   * password: no answer to a browser may carry it. The history knows it as well.
   */
  constructor({
    dataDir,
    accounts,
    sessions,
    history,
    serverState = history?.serverState ?? (() => null),
    processOptions = {},
  }) {
    this.dataDir = fs.realpathSync(dataDir);
    this.directory = path.join(this.dataDir, "native-sessions");
    this.accounts = accounts;
    this.sessions = sessions;
    this.history = history;
    this.serverState = serverState;
    this.processOptions = processOptions;
    this.processCache = new Map();
  }
  /** The launch file of the session's current launch (session-own-folder.js). */
  file(id) {
    if (!validId(id)) throw problem(serverMessages.common.invalidSessionId);
    return path.join(sessionFolder(this.directory, id), `${id}.launch.json`);
  }
  /** Removes what a launch from before the session had a folder of its own left. */
  discardShared(id) {
    const flat = path.join(this.directory, `${id}.launch.json`);
    for (const file of [flat, receiptPath(flat), activityPath(flat)])
      fs.rmSync(file, { force: true });
    for (const plugin of [`${id}.claude`, `${id}.claude-activity`, `${id}.claude-stream`])
      removeTreeSync(this.directory, plugin);
    fs.rmSync(path.join(this.directory, `${id}.tui.json`), { force: true });
  }
  async prepare({ id, account, cwd, launch, purpose, replace = false } = {}) {
    if (purpose === "login" || account?.tool === "shell")
      return { ...launch, nativeBinding: { enabled: false, version: 1 } };
    const selected = this.accounts.get(account?.id);
    if (selected.tool !== account.tool || !isCodingCli(account.tool))
      throw problem(serverMessages.common.invalidCliProfile);
    if (fs.existsSync(this.file(id)) && !replace)
      throw problem(serverMessages.sessions.nativeBindingAlreadyExists, 409);
    const canonical = fs.realpathSync(cwd);
    // Everything of this launch lives in the session's own folder, the only part of
    // the shared one a sandboxed session is granted.
    const own = ownFolder(this.directory, id);
    const file = path.join(own, `${id}.launch.json`);
    ensureDir(own);
    if (replace) {
      this.processCache.clear();
      this.discardShared(id);
      fs.rmSync(receiptPath(file), { force: true });
      fs.rmSync(activityPath(file), { force: true });
    }
    const token = randomBytes(24).toString("hex");
    const env = {
      ...launch.env,
      AGENTPIER_NATIVE_BINDING_FILE: file,
      AGENTPIER_NATIVE_BINDING_TOKEN: token,
    };
    const args = [...(launch.args || [])];
    const record = cliDriver(account.tool).binding.addHooks(
      { args, env },
      {
        id,
        directory: own,
        script: modulePath,
        cliVersion: launch.cliVersion,
        isCliVersion,
        ensureDir,
        write: writeJsonAtomic,
        quote,
        fail: (key) => problem(serverMessages.sessions[key], 409),
      },
    );
    writeJsonAtomic(file, {
      id,
      accountId: selected.id,
      tool: selected.tool,
      cwd: canonical,
      token,
      createdAt: new Date().toISOString(),
      ...record,
    });
    // The CLI runs this module as a hook subprocess and the hook writes its receipt
    // and activity through a temporary file next to the plugin and TUI files, so the
    // session's own folder is writable; the other sessions' folders are not granted.
    return [
      { access: "allow", path: own },
      { access: "read", path: process.execPath },
      { access: "read", path: modulePath },
    ].reduce((granted, grant) => addGrant(granted, grant), {
      ...launch,
      args,
      env,
      nativeBinding: { enabled: true, version: 1 },
    });
  }
  /**
   * A hook's claim (`claimNativeSession`), answered for the request broker. The
   * receipt is the one the hook would have written and proves the same: the claim
   * carries the launch's token and project, the server reads the CLI process from
   * the session's own pane instead of taking the hook's word (`resolveRuntime`), and
   * a CLI that was replaced while the claim ran, or a second live one, gets none.
   */
  async claim(sessionId, { token, providerSessionId, cwd, pid }) {
    let ok = false;
    try {
      const session = await this.sessions.get(sessionId);
      if (session.status !== "running" || !session.nativeBinding?.enabled) throw Error();
      const proof = await (this.processOptions.resolveRuntime || resolveRuntime)({
        session,
        claimedPid: pid,
        sessions: this.sessions,
        accounts: this.accounts,
      });
      const started = (id) => {
        const start = pidStart(id);
        return id === proof.pid && start !== proof.pidStart ? null : start;
      };
      recordNativeSession(
        { session_id: providerSessionId, ...(cwd ? { cwd } : {}) },
        {
          AGENTPIER_NATIVE_BINDING_FILE: this.file(sessionId),
          AGENTPIER_NATIVE_BINDING_TOKEN: token,
        },
        { pid: proof.pid, ps: started },
      );
      ok = true;
    } catch {}
    return { reply: { type: "binding-result", ok } };
  }
  async resolve(session, { forInput = false } = {}) {
    const receipt = this.verifiedReceipt(session);
    if (session.tool === "shell" || session.purpose === "login") return null;
    const value = await bindingOf(session.tool).resolve?.(this, session, {
      forInput,
      receipt,
      launch: this.verifiedLaunch(session),
      resolveProcess: resolveCodexProcess,
    });
    if (value) return value;
    if (forInput) return null;
    return receipt
      ? {
          id:
            receipt.providerSessionId === null
              ? null
              : providerId(receipt.providerSessionId),
          updatedAt: receipt.updatedAt,
        }
      : null;
  }
  /** What the CLI last reported about its own activity in this launch. */
  activity(session) {
    if (!session?.nativeBinding?.enabled) return null;
    return readNativeActivity(this.directory, session);
  }
  /**
   * The activity report as the CLI's driver reads it (Claude Code ends a running turn
   * its transcript shows as interrupted with Esc, which sends no hook).
   */
  async reportedActivity(session) {
    const activity = this.activity(session);
    const report = bindingOf(session?.tool).reportedActivity;
    return report ? report(this, session, activity) : activity;
  }
  /** The record of the session's current launch, or null when it is not this one's. */
  verifiedLaunch(session) {
    try {
      const launch = readJson(this.file(session.id));
      if (
        launch.id === session.id &&
        launch.accountId === session.accountId &&
        launch.tool === session.tool &&
        launch.cwd === fs.realpathSync(session.cwd)
      )
        return launch;
    } catch {}
    return null;
  }
  verifiedReceipt(session) {
    try {
      const launch = this.verifiedLaunch(session);
      if (!launch) return null;
      const receipt = readJson(receiptPath(this.file(session.id)));
      if (
        receipt.id !== launch.id ||
        receipt.accountId !== launch.accountId ||
        receipt.tool !== launch.tool ||
        receipt.cwd !== launch.cwd ||
        receipt.token !== launch.token
      )
        throw Error("Unverified native receipt");
      if (
        !Number.isInteger(receipt.pid) ||
        !receipt.pidStart ||
        !receipt.updatedAt ||
        !Number.isFinite(Date.parse(receipt.updatedAt))
      )
        throw Error("Unverified native receipt");
      if (session.status === "running" && pidStart(receipt.pid) !== receipt.pidStart)
        throw Error("Unverified native receipt");
      if (receipt.providerSessionId !== null) providerId(receipt.providerSessionId);
      return receipt;
    } catch {}
    return null;
  }
  async discard(id) {
    try {
      if (!validId(id)) return;
      this.discardShared(id);
      await removeTree(this.directory, id);
    } catch (error) {
      console.error(`The files of session ${id} could not be removed:`, error.message);
    }
  }
}
// These Claude Code events only report activity; they carry no new identity.
const activityOnly = new Set([
  "MessageDisplay",
  "Stop",
  "StopFailure",
  "PermissionRequest",
  "PreToolUse",
  "Elicitation",
  "SessionEnd",
]);
export async function runNativeSessionHook({
  env = process.env,
  input = process.stdin,
  // The hook process's own start, before this module's imports loaded: the closest
  // AgentPier gets to the event's time (Claude Code's payload carries none).
  at = Math.round(performance.timeOrigin) || Date.now(),
  ps,
} = {}) {
  const warn = (error) =>
    process.stderr.write(`agentpier-reader: ${String(error.message).slice(0, 240)}\n`);
  let payload;
  try {
    let text = "";
    for await (const chunk of input) {
      text += chunk;
      if (text.length > 1024 * 1024) throw Error("Native hook payload is too large");
    }
    payload = text.trim() ? JSON.parse(text) : {};
  } catch (error) {
    return warn(error);
  }
  if (!activityOnly.has(payload?.hook_event_name))
    try {
      recordNativeSession(payload, env, { ps });
    } catch (error) {
      if (!error.processUnreadable || !(await claimNativeSession(payload, env)))
        warn(error);
    }
  try {
    // Codex reports its turns through the app-server proxy instead.
    const { tool } = readJson(env.AGENTPIER_NATIVE_BINDING_FILE);
    const activity = bindingOf(tool).hookActivity?.(payload) ?? null;
    if (activity) recordNativeActivity({ ...activity, at }, env);
  } catch (error) {
    warn(error);
  }
  // The receipt and activity files stay for restarts; this push lets an open chat
  // read again at once instead of waiting for the file watcher. Bounded: a stopped
  // server never holds the hook.
  const push = env.AGENTPIER_REQUEST_FILE ? hookPush(payload) : null;
  if (push) await pushNative(push, { env });
}
// Input Claude Code writes itself and submits as a prompt: a background task's or
// subagent's notification, a peer or channel message, a system reminder.
const generatedPrompt =
  /^\s*<(?:task-notification|peer-message|channel-message|system-reminder)[\s>]/;

/**
 * Who submitted a prompt: "owner" (typed in the terminal or sent from AgentPier's
 * chat) or "generated". A payload that names its origin decides; otherwise its text.
 */
export function promptOrigin(payload) {
  const kind = payload?.origin?.kind;
  if (typeof kind === "string") return kind === "human" ? "owner" : "generated";
  return typeof payload?.prompt === "string" && generatedPrompt.test(payload.prompt)
    ? "generated"
    : "owner";
}

/** What a hook payload tells an open chat (native-push.js), or null for nothing. */
export function hookPush(payload) {
  const event = payload?.hook_event_name;
  if (event === "MessageDisplay") {
    // A sub-agent's text is not the session's reply; the transcript keeps it apart.
    if (payload.agent_id) return null;
    return {
      type: "claude-display",
      turnId: payload.turn_id,
      messageId: payload.message_id,
      index: payload.index,
      final: payload.final === true,
      delta:
        typeof payload.delta === "string" ? payload.delta.slice(0, maxReplyText) : "",
    };
  }
  const limit = claudeLimitFailure(payload);
  return {
    type: "activity",
    event,
    ...(event === "UserPromptSubmit" ? { prompt: promptOrigin(payload) } : {}),
    ...limit,
    ...(event === "Stop" &&
    !payload.agent_id &&
    typeof payload.last_assistant_message === "string"
      ? { lastAssistantMessage: payload.last_assistant_message.slice(0, maxReplyText) }
      : {}),
  };
}

if (isMainModule(import.meta.url) && process.argv[2] === "--record") {
  await runNativeSessionHook();
}
