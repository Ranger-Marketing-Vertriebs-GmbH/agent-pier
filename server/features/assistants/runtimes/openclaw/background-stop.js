import { setTimeout as delay } from "node:timers/promises";

// Ending an agent's background commands from outside its turns, through OpenClaw's
// own interface to them (the process list of its Control UI, since 2026.9; qualified
// on 2026.12.18, docs/assistant-shell-qualification.md (h)):
// - sessions.list `{ agentId, archived: "all", limit, offset }` answers the agent's
//   sessions in pages (`hasMore`, `nextOffset`), each row with its
//   `backgroundProcessCount`: the commands still running in the background, those a
//   restarted Gateway adopted included;
// - sessions.processes.list `{ key, agentId }` answers `{ sessionId, processes,
//   truncated }`: at most 50 rows, running ones first, each `{ processId, instanceId,
//   status, canStop, … }` (`status` "running", "completed", "failed" or "killed");
// - sessions.processes.stop `{ key, agentId, sessionId, processId, instanceId }`
//   answers `{ requested }` at once and makes `canStop` false; the command ends
//   shortly after (a durable `sleep`: 25 ms on systemd, 70 ms on launchd). Its row
//   stays "running" until OpenClaw has read the end back from the supervisor: at
//   once on systemd, where `systemctl stop` waits for the unit; on launchd at its
//   next look at the job, which it polls every 250 ms after `launchctl kill` (the
//   row said "killed" 345 ms after the stop). So the end is confirmed by the list,
//   never by the stop's answer.
// A durable command (a systemd user unit or launchd job, the default for a background
// command since 2026.12.18) is only ever ended this way: its unit's name is a hash
// OpenClaw keeps to itself, and nothing here looks for units or jobs.
const pageSize = 100;
// How long a session's commands may take to end after the last stop was requested.
const confirmMs = 5000;
const pollMs = 100;

// Ends the running background commands of one session; `left` counts those still
// running when the wait ended (or one, when the Gateway could not be asked).
async function stopSession(call, { key, agentId }, { now, sleep }) {
  const asked = new Set();
  let deadline = now() + confirmMs;
  for (;;) {
    let running;
    try {
      const listed = await call("sessions.processes.list", { key, agentId });
      running = (listed?.processes || []).filter((p) => p?.status === "running");
      for (const p of running) {
        if (!p.canStop || asked.has(p.instanceId)) continue;
        const answer = await call("sessions.processes.stop", {
          key,
          agentId,
          sessionId: listed.sessionId,
          processId: p.processId,
          instanceId: p.instanceId,
        });
        if (answer?.requested !== true) continue;
        asked.add(p.instanceId);
        deadline = now() + confirmMs;
      }
    } catch {
      // A session that changed or went meanwhile, or a Gateway that left.
      return { stopped: 0, left: 1 };
    }
    const waiting = running.filter((p) => asked.has(p.instanceId)).length;
    if (!running.length || now() >= deadline)
      return { stopped: asked.size - waiting, left: running.length };
    await sleep(pollMs);
  }
}

/**
 * Whether the Gateway itself lists a running background command of the session: it
 * knows the ones a restarted Gateway adopted, which the team plugin's record of the
 * new Gateway process never saw start (team-plugin/exec-processes.js).
 */
export async function backgroundCommandRunning(call, key) {
  const listed = await call("sessions.processes.list", { key });
  return (listed?.processes || []).some((p) => p?.status === "running");
}

/**
 * Ends every background command of the agent's sessions (chats, routine runs and
 * subagent sessions alike, archived ones included). `call(method, params)` is the
 * Gateway client's call. Resolves `{ stopped, left }`: how many commands ended and
 * how many still run; rejects when the agent's sessions could not be listed.
 */
export async function stopBackgroundCommands(
  call,
  agentId,
  { now = Date.now, sleep = delay } = {},
) {
  const total = { stopped: 0, left: 0 };
  for (let offset = 0; offset !== null;) {
    const page = await call("sessions.list", {
      agentId,
      archived: "all",
      limit: pageSize,
      offset,
    });
    for (const row of page?.sessions || []) {
      // Only a row the Gateway names as this agent's, whatever else it answered.
      if (row?.agentId !== agentId || typeof row.key !== "string") continue;
      if (!(row.backgroundProcessCount > 0)) continue;
      const ended = await stopSession(call, { key: row.key, agentId }, { now, sleep });
      total.stopped += ended.stopped;
      total.left += ended.left;
    }
    offset =
      page?.hasMore === true &&
      Number.isSafeInteger(page.nextOffset) &&
      page.nextOffset > offset
        ? page.nextOffset
        : null;
  }
  return total;
}
