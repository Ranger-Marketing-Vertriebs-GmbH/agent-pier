import { isDeepStrictEqual } from "node:util";

// OpenClaw's own run after a background command. An owner turn that starts a long
// `exec` ends while the command keeps running; when it exits, OpenClaw
// (`tools.exec.notifyOnExit`, on by default) runs the same session once more without
// an AgentPier attempt: 2026.10.3 (and older) through its heartbeat runner, whose
// agent events carry `isHeartbeat: true`; 2026.10.7 as an ordinary event turn with no
// mark (the team plugin counts those, background-commands.js). Each writes the
// completion's user entry with the input provenance
// `{ kind: "internal_system", sourceTool: "exec" }` (2026.11.6 adds the starting run's
// `runId` and frames the model prompt as "[OpenClaw exec completion]"; 2026.11.13 adds
// each command's duration and keeps its raw output, see
// team-plugin/exec-processes.js). Such a run works like any run
// of its chat (owner-runs.js); AgentPier only needs to know that it runs (a work
// goal waits for it, work-goal-nudges.js) and, for Telegram, that it was one
// (telegram-follow-ups.js).

/** How long a marked run counts as live at most. */
export const completionWindowMs = 2 * 3600000;
const maxRuns = 64;

/** The live heartbeat-driven runs, by session, from the Gateway's agent events. */
export class CompletionRuns {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.runs = new Map();
  }
  /** Takes every Gateway `agent` event. */
  observe(payload) {
    const { runId, sessionKey } = payload || {};
    if (typeof runId !== "string" || typeof sessionKey !== "string") return;
    const phase = payload.data?.phase;
    const run = this.runs.get(runId);
    if (payload.stream === "lifecycle" && ["end", "error"].includes(phase))
      return void this.runs.delete(runId);
    if (run && run.sessionKey !== sessionKey) return void this.runs.delete(runId);
    if (payload.isHeartbeat === false) return void (run && this.runs.delete(runId));
    if (payload.isHeartbeat !== true || run) return;
    this.runs.set(runId, { runId, sessionKey, at: this.now() });
    if (this.runs.size > maxRuns) this.runs.delete(this.runs.keys().next().value);
  }
  /** The runs live in this session. */
  live(sessionKey) {
    const now = this.now();
    for (const [id, run] of this.runs)
      if (now - run.at > completionWindowMs) this.runs.delete(id);
    return [...this.runs.values()].filter((r) => r.sessionKey === sessionKey);
  }
  clear() {
    this.runs.clear();
  }
}

export const completionTranscriptLimit = 200;
const execProvenance = (p) => {
  if (!p || typeof p !== "object") return false;
  const { runId, ...rest } = p;
  return (
    (runId === undefined || typeof runId === "string") &&
    isDeepStrictEqual(rest, { kind: "internal_system", sourceTool: "exec" })
  );
};
/**
 * Whether a `sessions.get` page shows `runId` as an exec completion run: the entry
 * right before the run's first record (`__openclaw.runId`) is a user entry with
 * the exec provenance (2026.11.6 adds the `runId` of the run that started the
 * command; nothing else). Telegram delivery of a follow-up run's reply needs no
 * more (telegram-follow-ups.js): it grants nothing.
 */
export function completionRun(messages, runId) {
  if (!Array.isArray(messages) || typeof runId !== "string") return false;
  const first = messages.findIndex((m) => m?.__openclaw?.runId === runId);
  const entry = first > 0 ? messages[first - 1] : null;
  return (
    entry?.role === "user" &&
    (entry.__openclaw?.runId ?? runId) === runId &&
    execProvenance(entry.provenance)
  );
}

/**
 * Whether a `sessions.get` page shows `runId` as the runtime's own run that takes up
 * work a restart interrupted (OpenClaw 2026.11.13, "The Gateway restarted while you
 * were working…"): the entry right before the run's first record is that resume
 * input (the port's `entry.resume`). Its reply continues the chat's latest turn like
 * an exec completion's (telegram-follow-ups.js).
 */
export function resumeRun(messages, runId) {
  if (!Array.isArray(messages) || typeof runId !== "string") return false;
  const first = messages.findIndex((m) => m?.__openclaw?.runId === runId);
  const entry = first > 0 ? messages[first - 1] : null;
  return entry?.entry?.resume === true;
}
