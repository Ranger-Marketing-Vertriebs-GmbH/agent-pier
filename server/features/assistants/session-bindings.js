// Which turn a runtime session's call belongs to (TeamBridge.bound, turn, agentOf):
// AgentPier's ledger and store, never anything the call itself claims.
import { assistantProblem } from "./assistant-validation.js";
import { noteResumeRun } from "./resume-adoption.js";
import { turnRefusal } from "./run-confirmation.js";

export const activeStates = new Set(["pending", "accepted", "running"]);

/** The active attempts bound to a runtime session (`unresolved`: any unresolved one). */
export function boundAttempts(assistants, sessionKey, unresolved = false) {
  return assistants.ledger.pending().filter((a) => {
    const c = assistants.store.getConversation(
      assistants.ledger.getRequest(a.requestId).conversationId,
    );
    return (
      c.runtimeSessionKey === sessionKey && (unresolved || activeStates.has(a.state))
    );
  });
}

/** An attempt's request, chat agent and origin, and whether `agentId` runs it now. */
export function attemptTurn(assistants, teams, attempt, agentId) {
  const request = assistants.ledger.getRequest(attempt.requestId),
    parent = assistants.store.getAssistant(
      assistants.store.getConversation(request.conversationId).assistantId,
    ),
    origin = teams.store?.context(request.id);
  const current =
    !attempt.reviewedAt && parent.runtimeAgentId === agentId && !parent.archivedAt;
  return { attempt, parent, origin, current };
}

/** The agent with this runtime id, or null. */
export const agentByRuntimeId = (assistants, runtimeAgentId) =>
  assistants.store.listAssistants().find((a) => a.runtimeAgentId === runtimeAgentId) ||
  null;

/**
 * Whether `runId` is the run of `attempt`: the run its turn was sent as (the attempt
 * id, the sessions.send contract) or its runtime run, also one it adopted after a
 * restart (resume-adoption.js).
 */
export const attemptRun = (attempt, runId) =>
  runId === attempt.id || runId === attempt.runtimeRunId;

/**
 * The turns of `turns` (a session's bound attempts) a call `input` may bind to. A
 * call that names its run binds only to that run's own turn, never to another live
 * turn of its session: a run no attempt knows (OpenClaw's resume of a turn before
 * AgentPier adopted it, a background command's completion run while a turn is open,
 * a run the turn's chat outlived) gets no turn's grants. A call naming no run (a
 * plugin before 2.13) binds by its session alone.
 */
export const runTurns = (turns, input) =>
  input?.runId ? turns.filter((a) => attemptRun(a, input.runId)) : turns;

/**
 * Why a call of a session gets no turn (TeamBridge.prepare): `turns` are the session's
 * unresolved attempts. A run no attempt knows, beside an unresolved turn, waits
 * (TURN_UNCONFIRMED, the agent retries in a moment): it may be OpenClaw's resume of
 * that turn, adopted at once (noteResumeRun), or a run that ends before it. Otherwise
 * a turn whose send is only unacknowledged is told to wait, and anything else is
 * refused.
 */
export function callRefusal(assistants, turns, input) {
  if (
    input.runId &&
    turns.length &&
    !turns.some((a) => attemptRun(a, input.runId)) &&
    !assistants.ledger.attemptForRun(input.runId)
  ) {
    noteResumeRun(assistants, input.sessionKey, input.runId);
    return assistantProblem("turnUnconfirmed", 409);
  }
  return turnRefusal(turns.length === 1 ? turns[0] : null);
}
