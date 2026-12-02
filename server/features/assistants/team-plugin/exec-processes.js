// What the Gateway itself knows about the background commands of each session, for
// the counts a work goal's nudge waits on (background-commands.js) and the run of a
// plugin tool call (callRun). OpenClaw (2026.10.3 and 2026.10.7) names a process by an
// adjective-noun slug that is unique only among live processes, and tells the
// completion run only its first eight characters (`Exec <status> (<id>, <exit>)`).
// So AgentPier needs every background process of the session with its full id and
// the run that started it. Only the Gateway's own hooks see them all, without reading the
// transcript:
// - after_tool_call of `exec`: a result with `status: "running"` is a backgrounded
//   process (`details.sessionId`), started by `ctx.runId`, with the call's
//   `timeoutSeconds`. OpenClaw
//   keeps its own "not started" mark (markToolExecutionNotStarted) private, so an
//   errored call counts as having started nothing only when its error is one that
//   OpenClaw raises before the command can start (`notStarted`, verbatim from
//   2026.10.3 and 2026.10.7): argument validation, the exec host checks marked
//   not started, or the process supervisor's checks before it spawns.
//   Every other error leaves an unknown process of its run (`unknown`): OpenClaw
//   may report an error after the command already ran in the background (an abort
//   after the yield). It refuses other runs' completions in that session only
//   until its run ends (agent_end), or `completingMs` at most;
// - a command a completion run starts belongs to the run whose processes that
//   completion reports, when they all are one run's (`creditedRun`): a render's
//   export and its check continue the turn that started the render;
// - llm_input (conversation access, runtime-config.js): the prompt of a completion
//   run lists its processes. OpenClaw 2026.10.3 frames them in its completion text
//   (a heartbeat run, `ctx.trigger: "heartbeat"`); 2026.10.7 sends each as the bare
//   line of an ordinary event turn (`ctx.trigger: "event"`, which only OpenClaw's
//   own session events set; a typed message is `"user"`); 2026.11.3 frames them again
//   after the envelope, 2026.11.5 under an `[OpenClaw exec completion]` header,
//   2026.11.13 there with each command's raw output on lines of its own. Every
//   shape but 2026.10.3's counts only with that trigger, and is marked `internal`
//   for AgentPier's proof, keyed
//   by the run, since before_tool_call names the run but not its trigger;
// - a Code Mode cell (2026.10.7) is named `exec` too, but runs no command itself:
//   each command it starts reports as a nested exec call of its own. Only
//   before_tool_call names its kind (`code_mode_exec`), so its result (`waiting`
//   while it awaits a nested call) is recognised by the call and never recorded;
// - gateway_start: the record is complete only when it existed before the Gateway
//   started serving, so no earlier process can be missing.
// A process leaves the record only when its end is positively observed, never by
// its pid: OpenClaw's exec session (and its completion) lasts until the command's
// output closes, so a shell that exits while `cmd &` runs on is still live.
// - a completion run lists it, and it is the session's only recorded process with
//   that prefix (several sharing one stay: which one ended is unknown);
// - the process tool reports it finished (`status` completed or failed with its
//   `sessionId`);
// - its own hard bound passed: the call's `timeoutSeconds` above zero, plus
//   `marginMs`; its prefix then stays refused for another `dropAfterMs`
//   (`dropped`), in case its completion is still on its way;
// - its session was reset, started anew or deleted (session_end): since 2026.11.13
//   that stops every non-durable command of the session, so the whole session's
//   entry and completion runs go at once.
// An ended process leaves the record `dropAfterMs` after its end, past any window
// its completion run can still prove in. A process without a known end or bound
// stays (with timeout 0 or none, a silent success that is never polled): its
// prefix keeps refusing other runs' completions in that session.
// Every bound keeps memory small and fails closed for one session only:
// - a session with more live processes than `maxProcesses` is uncertain;
// - past `maxSessions` the least recently used session is forgotten, and its key is
//   remembered in a bit filter: that session, and the rare one sharing its bits,
//   stays uncertain for the Gateway's life, every other session is unaffected;
// - an exec result that is neither running nor a known end (an approval that may
//   still start a command, an unknown shape) leaves an unknown process of its run,
//   as above, and so does an exec call forgotten past `maxPending`; a call still
//   open makes its session's record incomplete until it reports or its run ends.
// The record lives on globalThis, so a plugin reload in the same Gateway process
// keeps it.
const store = Symbol.for("agentpier.execProcesses");
export const execBounds = {
  maxProcesses: 4096,
  maxSessions: 4096,
  maxCompletions: 256,
  maxCalls: 1024,
  maxPending: 1024,
  dropAfterMs: 2 * 3600000,
  marginMs: 10 * 60000,
  // A 2026.10.7 completion run counts as under way this long at most: its agent_end
  // may never come (an attempt that throws, a detached or finalizing one).
  completingMs: 30 * 60000,
};
const filterBits = 1 << 20;
// Exec results that never leave a process running for a later completion.
const ended = new Set([
  "completed",
  "failed",
  "denied",
  "spawn-failed",
  "run-aborted",
  "approval-unavailable",
  "approval-state-write-failed",
  "missing-run-id",
  "operand-drift",
  "skipped",
  // A before_tool_call block (buildBlockedToolResult) before anything ran.
  "blocked",
]);
// Errors OpenClaw 2026.10.3 and 2026.10.7 raise before an exec command can start:
// argument validation (validation.js validateToolArguments), resolveExecTarget,
// whose errors are marked not started, and the supervisor's checks before it spawns.
const notStarted = [
  /^Validation failed for tool "exec":\n/,
  /^This session requires a sandbox, but its sandbox runtime is unavailable\.$/,
  /^Elevated execution is unavailable because this session requires a sandbox\.$/,
  /^exec host not allowed \(requested [a-z]+; this session requires a sandbox\)\.$/,
  /^exec host not allowed \(requested [a-z]+; configured host is [a-z]+; set tools\.exec\.host=[a-z]+(?: or [a-z]+)* to allow this override\)\.$/,
  // 2026.10.7 supervisor startRun, before it spawns.
  /^Execution command and arguments must not contain NUL bytes\. Remove them and retry\.$/,
  /^spawn argv cannot be empty$/,
  /^PTY is unavailable when execution requires process-tree cleanup$/,
];
// An errored call's whole message (the hook's `error` is only its first line). An
// error thrown inside the exec tool (2026.10.7: the supervisor's) comes as JSON text
// whose details carry `{ status: "error", tool: "exec", error: <message> }`.
function startedNothing(event) {
  if (typeof event.error !== "string") return false;
  const { content, details } = event.result || {};
  const text =
    details?.status === "error" && details.tool === "exec"
      ? details.error
      : Array.isArray(content) && content.length === 1 && content[0]?.type === "text"
        ? content[0].text
        : event.error;
  return typeof text === "string" && notStarted.some((p) => p.test(text.trim()));
}

export function execRecord() {
  return (globalThis[store] ??= {
    complete: false,
    sessions: new Map(),
    completions: new Map(),
    calls: new Map(),
    pending: new Map(),
    forgotten: new Uint32Array(filterBits / 32),
  });
}

// The forgotten sessions' filter: three FNV-1a hashes of the key.
function bits(key) {
  const out = [];
  for (let seed = 0; seed < 3; seed += 1) {
    let h = (0x811c9dc5 ^ seed) >>> 0;
    for (let i = 0; i < key.length; i += 1)
      h = Math.imul(h ^ key.charCodeAt(i), 0x01000193) >>> 0;
    out.push(h % filterBits);
  }
  return out;
}
const forget = (record, key) => {
  for (const b of bits(key)) record.forgotten[b >>> 5] |= 1 << (b & 31);
};
const forgotten = (record, key) =>
  bits(key).every((b) => record.forgotten[b >>> 5] & (1 << (b & 31)));

// The entry of a session, most recently used last; created only when needed.
function session(record, key, create = true) {
  let entry = record.sessions.get(key);
  if (entry) {
    prune(entry);
    record.sessions.delete(key);
  } else if (create) {
    // A session forgotten before may have had processes this entry never saw.
    entry = {
      processes: [],
      dropped: [],
      unknown: [],
      uncertain: forgotten(record, key),
    };
    // Entries with nothing left go first; only then is a live one forgotten.
    if (record.sessions.size >= execBounds.maxSessions)
      for (const [k, e] of record.sessions) tidy(record, k, e);
    if (record.sessions.size >= execBounds.maxSessions) {
      // The least recently used one without a recorded process, else the oldest.
      const idle = [...record.sessions].find(([, e]) => !e.processes.length);
      const oldest = idle ? idle[0] : record.sessions.keys().next().value;
      record.sessions.delete(oldest);
      forget(record, oldest);
    }
  } else return null;
  record.sessions.set(key, entry);
  return entry;
}
const bounded = (map, max, key, value) => {
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value);
};
// Removes processes whose end, or bound, lies long enough behind.
// A removed process stays a candidate under its prefix (`dropped`, with the run
// that started it) for one more window, so a completion still on its way is judged
// against it like before.
function prune(entry, now = Date.now()) {
  entry.dropped = entry.dropped.filter((d) => now - d.at < execBounds.dropAfterMs);
  // An entry an older plugin made before a reload in the same Gateway has no list.
  entry.unknown = (entry.unknown ?? []).filter(
    (u) => now - u.at < execBounds.completingMs,
  );
  entry.processes = entry.processes.filter((p) => {
    const gone = p.endedAt
      ? now - p.endedAt >= execBounds.dropAfterMs
      : p.timeoutSec > 0 && now - p.at > p.timeoutSec * 1000 + execBounds.marginMs;
    if (gone) entry.dropped.push({ prefix: p.id.slice(0, 8), runId: p.runId, at: now });
    return !gone;
  });
  const excess = entry.processes.length - execBounds.maxProcesses;
  if (excess > 0) {
    entry.uncertain = true;
    entry.processes.splice(0, excess);
  }
}
// An entry with nothing left to remember goes, so it never pushes a live session
// out of the bound (an uncertain one stays).
function tidy(record, key, entry) {
  prune(entry);
  if (
    !entry.processes.length &&
    !entry.dropped.length &&
    !entry.unknown.length &&
    !entry.uncertain
  )
    record.sessions.delete(key);
}
// Only when the report can mean that one process: every recorded process it could
// name counts, ended ones included (an ended process's completion may still be
// delivered after the process tool showed its end).
function ending(entry, prefix, now = Date.now()) {
  const found = entry.processes.filter((p) => p.id.slice(0, 8) === prefix);
  if (entry.dropped.some((d) => d.prefix === prefix)) return;
  if (found.length === 1 && !found[0].endedAt) found[0].endedAt = now;
}
// The process tool names a process by its whole id: that one process ended, whatever
// shares its prefix. It stays a candidate like any ended process.
function endingById(entry, id, now = Date.now()) {
  const found = entry.processes.filter((p) => p.id === id);
  if (found.length === 1 && !found[0].endedAt) found[0].endedAt = now;
}

// OpenClaw 2026.10.3's completion prompt (heartbeat-events-filter
// buildExecEventPrompt): one line per process, `Exec <status> (<first 8 characters
// of its id>, <exit>)`, then ` :: <output>` folded to one line, or ` without
// captured stdout/stderr.`.
const detailsStart =
  "An async command you ran earlier has completed. The command completion details are:\n\n";
// OpenClaw 2026.11.5's header (agent-runner-run-params) before the same lines.
const execHeader = "[OpenClaw exec completion]\n";
const detailsEnd = "\n\nTreat this completion";
const processLine =
  /^Exec [a-z]+ \(([A-Za-z0-9_-]{1,8}), [^)\n]*\)(?: :: .*| without captured stdout\/stderr\.)?$/;
// OpenClaw's fixed note after a process line when the command hit its timeout
// (user-facing-text EXEC_TIMEOUT_RETRY_GUIDANCE), accepted verbatim and only there
// (the same wording in 2026.11.3 and 2026.11.6).
const timeoutGuidance = new Set([
  "The command was terminated, but external side effects may already have completed. Verify the resulting state before retrying. Do not automatically rerun commands unless repeating them is safe. Use a higher timeout only when the command is known to be safe to retry.",
]);
// OpenClaw 2026.10.7's envelope before a turn's prompt (injectTimestamp:
// `[<weekday> YYYY-MM-DD HH:MM <zone>] `); it leaves it out for an invalid zone.
const envelope =
  /^\[(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{4}-\d{2}-\d{2} \d{2}:\d{2}(?: [A-Za-z0-9:+-]{1,16})?\] /;
// OpenClaw 2026.11.13 (agent-runner-run-params, bash-tools.exec-notify): the header,
// then each completion as `Exec <status> (<id>, <exit>, <duration>)` ending in
// ` with no output.` or `:` (`, last <n> of <m> output chars…:`) and followed by
// its raw output, several joined by a newline (session-event-batch), then this note
// as the last paragraph.
const batchEnd = "\n\nTreat each completion result above as an internal continuation";
const exitLine =
  /^Exec [a-z]+ \(([A-Za-z0-9_-]{1,8}), [^)\n]*\)(?: with no output\.|:|, last \d+ of \d+ output chars(?: \([^\n]*\))?:)$/;
// The output is no longer folded into one line, so an output line that looks like a
// completion counts too: the body must start with one, and an extra id can only make
// a credit fail closed (creditedRun) or end the one process its prefix names early.
function exitIds(body) {
  const lines = body.split("\n");
  if (!exitLine.test(lines[0])) return null;
  return lines.map((l) => exitLine.exec(l)?.[1]).filter(Boolean);
}
// Every non-empty line a process line, or the guidance once after one.
function processIds(body) {
  const ids = [];
  let noted = 0;
  for (const line of body.split("\n").filter((l) => l.trim())) {
    const id = processLine.exec(line)?.[1];
    if (id) ids.push(id);
    else if (timeoutGuidance.has(line) && ids.length > noted) noted = ids.length;
    else return null;
  }
  return ids.length ? ids : null;
}
/**
 * Whether the prompt has OpenClaw 2026.10.3's framing of a heartbeat run, without an
 * envelope. Every other shape (2026.10.7's bare lines, 2026.11.3's framing and
 * 2026.11.5's header, both after the envelope) comes as an event turn.
 */
export const framedCompletion = (text) =>
  typeof text === "string" && text.startsWith(detailsStart);
/**
 * The process ids a completion prompt reports, or null when they cannot all be read:
 * another prompt (no output, delivery off), a truncated list or any line that is not
 * a process line (an approval's `Exec finished (gateway id=…)` with raw output).
 * After the envelope: OpenClaw 2026.10.3's and 2026.11.3's framed prompt (`An async
 * command…` up to `Treat this completion`), 2026.11.5's header up to the same end,
 * 2026.11.13's header up to its own note, or 2026.10.7's bare lines, the whole prompt
 * and nothing else.
 */
export function completedProcesses(text) {
  if (typeof text !== "string") return null;
  // Only a prompt that is the completion itself, never text quoting one.
  const body = text.replace(envelope, "");
  const head = [detailsStart, execHeader].find((h) => body.startsWith(h));
  // 2026.11.13's note is a single last paragraph; its output may quote anything.
  const last = head === execHeader ? body.lastIndexOf(batchEnd) : -1;
  if (last > execHeader.length && !body.includes("\n", last + batchEnd.length))
    return exitIds(body.slice(head.length, last));
  if (head) {
    const end = body.indexOf(detailsEnd, head.length);
    return end < 0 ? null : processIds(body.slice(head.length, end));
  }
  return processIds(body);
}

/** The id an unknown process is reported by: it may be any process. */
export const unknownId = "*";
// Why the session's record may miss a process (a code for AgentPier's log), or null.
function gap(record, entry, sessionKey, pending) {
  if (record.complete !== true) return "late-start";
  if (entry ? entry.uncertain : forgotten(record, sessionKey))
    return forgotten(record, sessionKey) ? "forgotten" : "too-many";
  return pending ? "pending" : null;
}

/**
 * A snapshot of the record for a call of `runId` in `sessionKey` (diagnostics and
 * tests; AgentPier no longer needs it since AGENTPIER-276): whether the session's
 * record is complete, the run's completion and every background process of the
 * session that the completion's ids could stand for (the same first characters
 * OpenClaw reports), whichever run started it.
 */
export function execEvidence(sessionKey, runId) {
  const record = execRecord();
  const entry = session(record, sessionKey, false);
  if (entry) tidy(record, sessionKey, entry);
  const found = typeof runId === "string" && record.completions.get(runId);
  const completion = found && found.sessionKey === sessionKey ? found : null;
  const pending = [...record.pending.values()].some((p) => p.sessionKey === sessionKey);
  const ids = new Set(completion?.ids || []);
  // Every process the ids could stand for: recorded ones, those just removed and
  // the unknown ones (`*`), which could be any of them.
  const processes = [
    ...(entry?.processes || []).filter((p) => ids.has(p.id.slice(0, 8))),
    ...(entry?.dropped || [])
      .filter((d) => ids.has(d.prefix))
      .map((d) => ({ id: d.prefix, runId: d.runId })),
    ...(ids.size ? entry?.unknown || [] : []).map((u) => ({
      id: unknownId,
      runId: u.runId,
    })),
  ];
  // More than one message carries is never cut short: the record then proves nothing.
  const incomplete =
    gap(record, entry, sessionKey, pending) ||
    (processes.length > 256 ? "too-many" : null);
  const complete = !incomplete;
  return {
    complete,
    ...(incomplete && { incomplete }),
    processes: complete ? processes.map(({ id, runId: by }) => ({ id, runId: by })) : [],
    completion: completion && {
      runId,
      ids: completion.ids,
      at: completion.at,
      ...(completion.internal && { internal: true }),
    },
  };
}

/**
 * How many background commands of the session are still live by the record, how many
 * completion runs of 2026.10.7 run in it, and whether the record is complete for it
 * (as in `execEvidence`). Counts only: AgentPier
 * holds a goal's nudge while one runs, and needs no id, command or output for that.
 */
export function liveProcesses(sessionKey) {
  const record = execRecord();
  const entry = session(record, sessionKey, false);
  if (entry) tidy(record, sessionKey, entry);
  const pending = [...record.pending.values()].some((p) => p.sessionKey === sessionKey);
  const complete = !gap(record, entry, sessionKey, pending);
  // 2026.10.7's completion runs under way: the Gateway marks no agent event of
  // theirs, so only this record knows them (until their agent_end, or its bound).
  let completing = 0;
  const now = Date.now();
  for (const c of record.completions.values())
    if (c.internal && c.sessionKey === sessionKey && now - c.at < execBounds.completingMs)
      completing += 1;
  return {
    complete,
    running: entry ? entry.processes.filter((p) => !p.endedAt).length : 0,
    completing,
  };
}

/** The run of a plugin tool call (its execute context names no run). */
export const callRun = (sessionKey, toolCallId) =>
  execRecord().calls.get(`${sessionKey}\u0000${toolCallId}`) ?? null;

// An open exec call: its session, run and tool call (an id alone may repeat).
const callKey = (ctx) =>
  typeof ctx.toolCallId === "string"
    ? `${ctx.sessionKey}\u0000${ctx.runId ?? ""}\u0000${ctx.toolCallId}`
    : Symbol("exec call");

/**
 * The run a command of `runId` is credited to: when `runId` is a completion run whose
 * reported processes all belong to one run, that run (a chain of completions keeps
 * the turn that started its first command); otherwise `runId` itself.
 */
function creditedRun(record, entry, sessionKey, runId) {
  const completion = record.completions.get(runId);
  if (completion?.sessionKey !== sessionKey || entry.uncertain) return runId;
  // Another run's unknown process could be any of the reported ones.
  const runs = new Set(entry.unknown.filter((u) => u.by !== runId).map((u) => u.runId));
  for (const id of completion.ids) {
    const found = [
      ...entry.processes.filter((p) => p.id.slice(0, 8) === id),
      ...entry.dropped.filter((d) => d.prefix === id),
    ];
    if (!found.length) return runId;
    for (const p of found) runs.add(p.runId);
  }
  return runs.size === 1 ? [...runs][0] : runId;
}
// An exec call that may have left a process whose id nobody knows.
function unknownProcess(record, sessionKey, by) {
  const entry = session(record, sessionKey);
  // A call without a run is nobody's: it refuses every completion until it expires.
  const runId = typeof by === "string" ? creditedRun(record, entry, sessionKey, by) : "?";
  entry.unknown.push({ by: by ?? null, runId, at: Date.now() });
  prune(entry);
}

/** Records an exec result (after_tool_call); exported for the tests' fixture. */
export function recordExec(record, event, ctx) {
  const key = ctx.sessionKey;
  const call = record.pending.get(callKey(ctx));
  record.pending.delete(callKey(ctx));
  const details = event.result?.details;
  const runId = ctx.runId ?? event.runId;
  if (
    details?.status === "running" &&
    typeof details.sessionId === "string" &&
    typeof runId === "string"
  ) {
    const entry = session(record, key);
    const timeout = call?.timeoutSec ?? event.params?.timeoutSeconds;
    entry.processes.push({
      id: details.sessionId,
      runId: creditedRun(record, entry, key, runId),
      at: Date.now(),
      timeoutSec: Number.isFinite(timeout) && timeout > 0 ? timeout : 0,
    });
    prune(entry);
    return;
  }
  // A known end left nothing running: the command ran in the foreground and is over,
  // or never ran (OpenClaw also sets the hook's `error` for a failed or denied one).
  // Otherwise only a call OpenClaw refused before it could start.
  if (ended.has(details?.status) || startedNothing(event)) return;
  unknownProcess(record, key, runId);
}

// The session_end reasons whose session OpenClaw stopped every command of.
const sessionEnds = new Set(["reset", "new", "deleted"]);
/**
 * Forgets what the record holds of a session whose commands all stopped: its
 * processes, those just removed, unknown ones and its completion runs. A session the
 * bit filter forgot stays uncertain (session()).
 */
export function forgetSession(record, key) {
  record.sessions.delete(key);
  for (const [runId, completion] of record.completions)
    if (completion.sessionKey === key) record.completions.delete(runId);
}

export function registerExecProcesses(api) {
  const record = execRecord();
  // The first registration in a Gateway process precedes its start; a record that
  // only appears later may have missed processes and never becomes complete.
  api.on("gateway_start", () => {
    if (!record.started) record.complete = record.sessions.size === 0;
    record.started = true;
  });
  api.on(
    "before_tool_call",
    (event, ctx) => {
      if (
        typeof ctx?.toolCallId === "string" &&
        typeof ctx.runId === "string" &&
        typeof ctx.sessionKey === "string"
      )
        bounded(
          record.calls,
          execBounds.maxCalls,
          `${ctx.sessionKey}\u0000${ctx.toolCallId}`,
          ctx.runId,
        );
      return undefined;
    },
    { priority: 1100 },
  );
  // An exec call that goes ahead: registered last, after every hook that may block
  // it (OpenClaw stops at the first block). A later block still reports its result.
  api.on(
    "before_tool_call",
    (event, ctx) => {
      // A Code Mode cell; a cell forgotten past the bound counts as an exec call.
      if (event?.toolName === "exec" && event.toolKind === "code_mode_exec") {
        bounded((record.cells ??= new Map()), execBounds.maxPending, callKey(ctx), true);
        return undefined;
      }
      if (event?.toolName === "exec" && typeof ctx?.sessionKey === "string") {
        record.pending.set(callKey(ctx), {
          sessionKey: ctx.sessionKey,
          runId: ctx.runId,
          timeoutSec: event.params?.timeoutSeconds,
        });
        // A call forgotten past the bound is as unknown as one that never reported.
        if (record.pending.size > execBounds.maxPending) {
          const [oldest, call] = record.pending.entries().next().value;
          record.pending.delete(oldest);
          unknownProcess(record, call.sessionKey, call.runId);
        }
      }
      return undefined;
    },
    { priority: -1_000_000 },
  );
  api.on("after_tool_call", (event, ctx) => {
    if (typeof ctx?.sessionKey !== "string") return;
    if (event?.toolName === "exec" && !record.cells?.delete(callKey(ctx)))
      recordExec(record, event, ctx);
    // The process tool reports a finished process with its session id.
    const details = event?.result?.details;
    if (
      event?.toolName === "process" &&
      ["completed", "failed"].includes(details?.status) &&
      typeof details.sessionId === "string"
    ) {
      const entry = session(record, ctx.sessionKey, false);
      if (entry) endingById(entry, details.sessionId);
    }
  });
  api.on("agent_end", (_event, ctx) => {
    // An exec call of this run that never reported its result, and the run's unknown
    // processes, refuse other runs' completions no longer.
    for (const [key, call] of record.pending)
      if (call.runId === ctx?.runId) record.pending.delete(key);
    if (typeof ctx?.runId === "string")
      for (const entry of record.sessions.values())
        entry.unknown = (entry.unknown ?? []).filter((u) => u.by !== ctx.runId);
    // A completion is read only while its run lasts.
    if (typeof ctx?.runId === "string") record.completions.delete(ctx.runId);
  });
  // OpenClaw 2026.11.13 stops a session's background commands (durable ones aside,
  // which tool-guard.js refuses) and retires its completion runs when the session is
  // reset, started anew or deleted (session-reset-cleanup stopSessionExecProcesses,
  // openclaw#208578), before session_end names the session key that stays.
  api.on("session_end", (event, ctx) => {
    if (!sessionEnds.has(event?.reason)) return;
    const key = event?.sessionKey ?? ctx?.sessionKey;
    if (typeof key === "string") forgetSession(record, key);
  });
  // Conversation access (runtime-config.js): the model input of a completion run.
  api.on("llm_input", (event, ctx) => {
    const runId = event?.runId ?? ctx?.runId;
    if (typeof runId !== "string" || typeof ctx?.sessionKey !== "string") return;
    if (record.completions.has(runId)) return;
    // Whatever a user turn's text says, it reports no process (and ends none).
    if (ctx.trigger === "user") return;
    const ids = completedProcesses(event?.prompt);
    if (!ids) return;
    // The bare line counts only in an event turn: typed by anyone it is a user turn.
    const internal = ctx.trigger === "event";
    if (!framedCompletion(event.prompt) && !internal) return;
    // The completion's processes have ended: each that one prefix names alone.
    const entry = session(record, ctx.sessionKey, false);
    if (entry) for (const id of ids) ending(entry, id);
    bounded(record.completions, execBounds.maxCompletions, runId, {
      sessionKey: ctx.sessionKey,
      ids,
      at: Date.now(),
      ...(internal && { internal: true }),
    });
  });
}
