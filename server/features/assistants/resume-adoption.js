import { atLeast } from "../tools/cli-version-compare.js";
import { completionTranscriptLimit } from "./completion-runs.js";
import { ownHostSessionKey } from "./runtimes/runtime-for.js";

// OpenClaw 2026.11.13 takes up work a Gateway stop, restart or crash interrupted:
// after the next start it sends the session "The Gateway restarted while you were
// working. Resume your work: …" as a turn of its own (provenance `internal_system`,
// `sourceTool: "restart"`, the port entry's `resume`) and runs it under a new run id.
// The interrupted turn's own run is gone (`agent.wait` only times out). AgentPier
// adopts that run into the turn's attempt (RequestLedger.adopt): the attempt stays
// open and ends with the resumed run's outcome, so every waiter (the chat, Telegram,
// a lead, a member task, a session talk, a work goal) hears the real result, the
// chat stays busy while it runs, its tool calls bind to the turn with the turn's own
// origin and grants, and a stop aborts it (docs/assistant-gateway.md "Interrupted
// turns after a restart").
//
// Only an attempt sent by this process carries its launch (noteLaunch); after an
// AgentPier restart every open turn is uncertain anyway (assistant-service.js).
//
// Proof, from the session's transcript (`sessions.get`): the turn's own message
// (delivery key, the attempt id), then OpenClaw's resume input, then the run: the
// first record after that input names it, or, before the run wrote anything, the
// first run of the session no attempt knows that AgentPier heard of on this Gateway
// connection (a run event, gateway-wiring.js, or a tool call, team-bridge.js) while
// nothing follows the resume input. OpenClaw admits the resume before the messages
// queued behind it, so that first run is the resume's.
//
// Only an attempt whose run a restart may have ended is adopted: one sent to an
// earlier Gateway start of this process (its launch), or one already uncertain or
// interrupted (an AgentPier restart, a lost connection). The transcript is read for
// it during `resumeWindowMs` after a pass first found it so, and later only when a
// run of its session no attempt knows shows up. Without a resume by then, an
// accepted or running attempt is settled as interrupted for the owner's review, as
// before OpenClaw resumed anything.

/**
 * How long AgentPier waits for OpenClaw's resume of an interrupted turn. OpenClaw
 * admits every resume during its start, before any queued input, and its run reports
 * its first event within seconds; three minutes also cover a slow start with many
 * sessions and a busy model lane, and keep a turn whose resume never comes from
 * blocking its chat for long.
 */
export const resumeWindowMs = 3 * 60 * 1000;

// OpenClaw takes up interrupted work from this version on; earlier pins were patched
// to resume nothing, and the 2026.11.6 rollback target keeps its patches.
const resumesFrom = "2026.11.13";

/**
 * Whether the shared host's OpenClaw `version` resumes interrupted work (the runtime
 * view's `resumesWork`, runtime-view.js). An unknown version counts as the pinned one
 * only where `unknown` says so.
 */
export const resumesWork = (version, { unknown = false } = {}) =>
  version ? atLeast(version, resumesFrom) : unknown;

const open = new Set(["accepted", "running", "uncertain", "interrupted"]);
const unknownOutcome = new Set(["uncertain", "interrupted"]);

/** Records the Gateway start an attempt's turn was sent to (conversation-turns.js). */
export function noteLaunch(service, attemptId, generation) {
  (service.launches ??= new Map()).set(attemptId, generation ?? null);
}

/**
 * Whether `attempt` (unreviewed and open) of a chat with session `sessionKey` may
 * have lost its run to a restart of OpenClaw's Gateway and await its resume. Hermes
 * agents' sessions never resume on their own, nor does an OpenClaw before 2026.11.13
 * (the rollback target): its turns settle at once, as before OpenClaw resumed work.
 */
export function adoptable(service, attempt, sessionKey) {
  if (attempt.reviewedAt || !open.has(attempt.state)) return false;
  if (service.sending?.has(attempt.id) || ownHostSessionKey(sessionKey)) return false;
  if (!resumesWork(hostVersion(service), { unknown: true })) return false;
  if (unknownOutcome.has(attempt.state)) return true;
  const launches = service.launches;
  return (
    !!launches?.has(attempt.id) && launches.get(attempt.id) !== currentLaunch(service)
  );
}

const currentLaunch = (service) => service.runtime?.generationId ?? null;
// The shared host's OpenClaw version, or null while unknown.
function hostVersion(service) {
  try {
    return service.runtime?.status?.()?.version ?? null;
  } catch {
    return null;
  }
}

/**
 * The run that takes up `attempt` in `messages` (a `sessions.get` page with port
 * entries), or null: see the proof above. `candidate` is the first unknown run heard
 * of in the session, `known(runId)` whether a run belongs to an attempt.
 */
export function resumedRun(messages, attempt, candidate, known) {
  if (!Array.isArray(messages)) return null;
  const own = messages.findIndex(
    (m) => m?.entry?.role === "user" && m.entry.turnKey === attempt.id,
  );
  if (own < 0) return null;
  let resume = -1;
  for (let n = messages.length - 1; n > own && resume < 0; n--)
    if (messages[n]?.entry?.resume === true) resume = n;
  if (resume < 0) return null;
  const after = messages.slice(resume + 1);
  const first = after.findIndex((m) => typeof m?.entry?.runId === "string");
  // Another input before the run's first record: which run serves the resume is unclear.
  const before = first < 0 ? after : after.slice(0, first);
  if (before.some((m) => m?.entry?.role === "user")) return null;
  const runId = first < 0 ? candidate : after[first].entry.runId;
  return typeof runId === "string" && runId && !known(runId) ? runId : null;
}

/**
 * The turn's latest run when `messages` show it ended before the restart: the page's
 * last record is that run's final reply (the port entry's `ended`) and no resume
 * input follows it. Before any resume input that run is the turn's own; after one it
 * is the run adopted for the latest resume input (its `runtimeRunId`), which ended
 * just before a further restart. Its end event was lost
 * with the Gateway, and `agent.wait` no longer knows the run; null otherwise.
 */
export function endedRun(messages, attempt) {
  if (!Array.isArray(messages)) return null;
  const own = messages.findIndex(
    (m) => m?.entry?.role === "user" && m.entry.turnKey === attempt.id,
  );
  if (own < 0) return null;
  let from = own;
  for (let n = messages.length - 1; n > own && from === own; n--)
    if (messages[n]?.entry?.resume === true) from = n;
  // Before its adoption the attempt's run is its own (the sessions.send run id).
  const adopted = attempt.runtimeRunId !== attempt.id ? attempt.runtimeRunId : null;
  const runs = from === own ? [attempt.id, attempt.runtimeRunId] : [adopted];
  const last = messages.at(-1)?.entry;
  return messages.length - 1 > from &&
    last?.ended === true &&
    runs.filter(Boolean).includes(last.runId)
    ? last.runId
    : null;
}

/**
 * A run of session `sessionKey` that no attempt knows (a run event or a tool call):
 * while a turn of its chat awaits a resume, the first such run on this connection is
 * remembered and that chat reconciled at once. Never throws.
 */
export function noteResumeRun(service, sessionKey, runId) {
  try {
    if (typeof runId !== "string" || !runId) return;
    const runs = (service.resumeRuns ??= new Map());
    if (runs.has(sessionKey) || service.ledger.attemptForRun(runId)) return;
    const conversation = service.store.conversationOfSession(sessionKey);
    if (!conversation || !awaiting(service, conversation)) return;
    runs.set(sessionKey, runId);
    service.reconcile?.({ full: false, chats: [conversation.id] }).catch(() => {});
  } catch {
    /* Only a hint: the reconciler's own reads decide. */
  }
}

// Whether a turn of `conversation` awaits a resume.
function awaiting(service, conversation) {
  return service.ledger
    .unresolved()
    .some(
      (a) =>
        service.ledger.getRequest(a.requestId).conversationId === conversation.id &&
        adoptable(service, a, conversation.runtimeSessionKey),
    );
}

/**
 * Adopts the resumed run of `attempt` when the transcript proves it (run-reconciler.js,
 * attempt-recovery.js), or completes the attempt when its own run had already ended
 * before the restart (endedRun). Reads the transcript only while the attempt may
 * still be resumed (see above). Returns the adopted or completed attempt, or null;
 * never throws (a transcript it cannot read proves nothing).
 */
export async function adoptResumed(service, attempt, conversation, sessions) {
  const key = conversation.runtimeSessionKey;
  const waits = (service.resumeWaits ??= new Map());
  // A turn confirmed meanwhile (a late send acknowledgement, a run event) awaits no
  // resume: its window starts afresh should a restart end its run later.
  if (!adoptable(service, attempt, key)) {
    waits.delete(attempt.id);
    return null;
  }
  const candidate = service.resumeRuns?.get(key) ?? null;
  const now = service.now?.() ?? Date.now();
  if (!waits.has(attempt.id)) waits.set(attempt.id, now);
  if (!candidate && now - waits.get(attempt.id) >= resumeWindowMs) return null;
  const page = await Promise.resolve()
    .then(() => sessions.get({ key, limit: completionTranscriptLimit, timeoutMs: 5000 }))
    .catch(() => null);
  const runId = resumedRun(
    page?.messages,
    attempt,
    candidate,
    (id) => !!service.ledger.attemptForRun(id),
  );
  const ended = runId ? null : endedRun(page?.messages, attempt);
  if (ended) {
    const done = service.ledger.transition(
      attempt.id,
      "completed",
      { runtimeRunId: ended, endedBeforeRestart: true },
      { from: attempt.state },
    );
    if (done.state !== "completed") return null;
    waits.delete(attempt.id);
    service.changed?.({ conversationId: conversation.id });
    return done;
  }
  if (!runId) return null;
  const adopted = service.ledger.adopt(attempt.id, runId);
  if (adopted.runtimeRunId !== runId || adopted.state !== "running") return null;
  noteLaunch(service, attempt.id, currentLaunch(service));
  waits.delete(attempt.id);
  service.resumeRuns?.delete(key);
  service.changed?.({ conversationId: conversation.id });
  return adopted;
}

/**
 * Whether `attempt` of a chat with session `sessionKey`, still adoptable, waited for
 * its resume longer than `resumeWindowMs`: the reconciler then settles an accepted or
 * running one as interrupted. One no longer adoptable (confirmed by its own run on
 * the running Gateway) is never overdue, and its wait is forgotten.
 */
export function resumeOverdue(service, attempt, sessionKey) {
  if (!adoptable(service, attempt, sessionKey)) {
    service.resumeWaits?.delete(attempt.id);
    return false;
  }
  const since = service.resumeWaits?.get(attempt.id);
  const now = service.now?.() ?? Date.now();
  return since !== undefined && now - since >= resumeWindowMs;
}

/**
 * Whether a turn of agent `assistantId` is in OpenClaw's restart resume: it awaits its
 * resume (adoptable, within `resumeWindowMs` of the first pass that found it so) or
 * runs the resumed run AgentPier adopted. OpenClaw admits a resume with the agent's
 * configuration as it is then and fails the run ("Session event configuration
 * changed", SESSION_WORK_START_CHANGED) when the agent's own entry changes while it
 * prepares, so the write guard re-apply leaves such an agent alone meanwhile
 * (write-guard-reapply.js). Never throws.
 */
export function resumePending(service, assistantId) {
  try {
    const now = service.now?.() ?? Date.now();
    return service.ledger.unresolved().some((attempt) => {
      const { conversationId } = service.ledger.getRequest(attempt.requestId);
      const conversation = service.store.getConversation(conversationId);
      if (conversation.assistantId !== assistantId) return false;
      if (attempt.resumed && ["accepted", "running"].includes(attempt.state)) return true;
      if (!adoptable(service, attempt, conversation.runtimeSessionKey)) return false;
      const since = service.resumeWaits?.get(attempt.id);
      return since === undefined || now - since < resumeWindowMs;
    });
  } catch {
    return false;
  }
}

/** Forgets what this module kept of attempts that are no longer open (`open`: ids). */
export function forgetResumes(service, open) {
  for (const map of [service.resumeWaits, service.launches])
    for (const id of map?.keys() || []) if (!open.has(id)) map.delete(id);
}
