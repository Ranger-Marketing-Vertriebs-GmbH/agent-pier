import { settleUnreviewable } from "./attempt-recovery.js";
import { completionTranscriptLimit } from "./completion-runs.js";
import { titleAfterReply } from "./generated-titles.js";
import { runtimeForSession } from "./runtimes/runtime-for.js";
import { runFailure } from "./routine-failures.js";

export function terminalState(result) {
  if (result.status === "ok")
    return result.stopReason === "rpc" || result.aborted ? "cancelled" : "completed";
  if (result.status === "error") return "failed";
  if (result.status === "aborted") return "cancelled";
  return null;
}
// OpenClaw 2026.10.3 ends a run whose model stayed silent with a `chat` error of
// `errorKind: "timeout"`; `agent.wait` then reports only the error text.
function timedOut(service, runId, result) {
  return (
    service.runFailures?.get(runId) === "timeout" ||
    typeof result.timeoutPhase === "string"
  );
}
// A run the model provider refused (an auth failure, a cool-down, a quota): OpenClaw
// reports its own text in `error` ("⚠️ 401 …"). The turn keeps it, redacted and
// without the warning sign, so the chat can show it (AGENTPIER-411).
function providerFailure(result) {
  const error =
    typeof result.error === "string" ? result.error.replace(/^\s*⚠️\s*/u, "") : "";
  const failure = runFailure({ ...result, error });
  if (failure?.reason !== "model") return {};
  const message = failure.message || "";
  return { failure: "provider", ...(message ? { failureMessage: message } : {}) };
}
// OpenClaw's own commands that start the chat's next lifecycle (`/new <model>` too).
const resetsChat = (text) =>
  typeof text === "string" && /^\/(?:reset|new)(?:\s|$)/i.test(text.trim());
// The bare commands: `/reset`, `/new` and `/new default`. Anything after them may be
// a message body (`/reset soft <message>`, and `/new <text>` whose text names no
// model), which such a refused run would lose.
const bareReset = (text) =>
  typeof text === "string" && /^\/(?:reset|new(?:\s+default)?)$/i.test(text.trim());
// OpenClaw 2026.11.13 ends the run of a bare command with "session changed before
// sessions.send" (SessionMutationAuthorizationChangedError) once the command itself
// rotated the session it was authorized against: the reset took effect, and the
// chat's next turn reads the new lifecycle (the heartbeat contract pins both). Any
// command with more text keeps its failure, so the owner sees it and sends again.
export const resetRotated = (request, result) =>
  bareReset(request?.text) &&
  result?.status === "error" &&
  /SessionMutationAuthorizationChangedError|session changed before sessions\.send/.test(
    String(result.error || ""),
  );
// OpenClaw 2026.11.13 takes up work a Gateway restart or crash interrupted: after the
// next start it sends the session "The Gateway restarted while you were working.
// Resume your work: …" as its own turn (the entry's `resume`) and runs it without an
// AgentPier attempt (docs/assistant-gateway.md "Interrupted turns after a restart").
// The interrupted turn's own run is gone (`agent.wait` only times out), so its
// attempt is settled as resumed once the session no longer runs it and its transcript
// shows such a resume after the turn's own message (turnKey, the attempt id).
export function resumedAfter(messages, attemptId) {
  if (!Array.isArray(messages)) return false;
  const own = messages.findIndex(
    (m) => m?.entry?.role === "user" && m.entry.turnKey === attemptId,
  );
  return own >= 0 && messages.slice(own + 1).some((m) => m?.entry?.resume === true);
}
// The transcript is read only for a run the session no longer lists as active (a
// runtime that names no active runs never resumes on its own).
async function resumedByRuntime(sessions, key, session, runId, attemptId) {
  const active = session?.activeRunIds;
  if (!Array.isArray(active) || active.includes(runId)) return false;
  const page = await sessions.get({
    key,
    limit: completionTranscriptLimit,
    timeoutMs: 5000,
  });
  return resumedAfter(page?.messages, attemptId);
}
export async function reconcileRuns(service) {
  // The shared host, or a Hermes agent's own set: each run asks the runtime of its
  // chat's session, and only while that runtime takes calls.
  if (service.closed) return;
  for (const listed of service.ledger.unresolved()) {
    if (service.closed) return;
    // Its send decides first (conversation-turns.js).
    if (service.sending?.has(listed.id)) continue;
    // The list is a snapshot and every attempt before this one awaited the Gateway:
    // a send acknowledged meanwhile made this turn live, so decide on its state now.
    const attempt = service.ledger.getAttempt(listed.id);
    if (
      attempt.reviewedAt ||
      ["completed", "failed", "cancelled"].includes(attempt.state)
    )
      continue;
    const request = service.ledger.getRequest(attempt.requestId);
    const conversation = service.store.getConversation(request.conversationId);
    const runtime = runtimeForSession(conversation.runtimeSessionKey, service.runtime);
    if (!runtime.host.ready()) continue;
    try {
      // The pinned sessions.send contract uses the idempotency key as run identity.
      // Querying it is safe after a lost acknowledgement; sending it again is not.
      const { sessions } = runtime;
      const result = await sessions.wait({
        runId: attempt.runtimeRunId || attempt.id,
        waitMs: 1,
        timeoutMs: 3000,
      });
      const runId = result.runId || attempt.runtimeRunId;
      // A run the stall guard aborted fails as stalled, not cancelled (run-stall-guard.js).
      const stalled =
        service.runFailures?.get(runId || attempt.id) === "stalled" &&
        terminalState(result) === "cancelled";
      const state = stalled
        ? "failed"
        : resetRotated(request, result)
          ? "completed"
          : terminalState(result);
      if (state)
        service.ledger.transition(attempt.id, state, {
          runtimeRunId: runId,
          // A model that never answered in time (gateway-wiring.js runFailures).
          ...(stalled
            ? { failure: "stalled" }
            : state === "failed" && timedOut(service, runId || attempt.id, result)
              ? { failure: "timeout" }
              : state === "failed"
                ? providerFailure(result)
                : {}),
        });
      else {
        const described = await sessions.describe({
          key: conversation.runtimeSessionKey,
        });
        if (
          await resumedByRuntime(
            sessions,
            conversation.runtimeSessionKey,
            described.session,
            runId || attempt.id,
            attempt.id,
          )
        )
          service.ledger.resume(attempt.id);
        // Only from the state this pass saw: a turn acknowledged or confirmed while
        // it awaited the Gateway stays live (the bridge refuses tools without one).
        else if (described.session?.subagentRunState === "interrupted")
          service.ledger.transition(
            attempt.id,
            "interrupted",
            {},
            { from: attempt.state },
          );
        else if (attempt.state === "pending")
          service.ledger.transition(attempt.id, "uncertain", {}, { from: "pending" });
      }
      await service.history(conversation.id);
      // A long member task chat is reported to its lead (member-long-chats.js).
      if (state) service.teams?.memberLongChats?.check(conversation.id).catch(() => {});
      // OpenClaw's `/reset` or `/new` (from Telegram; the web chat answers both
      // itself) gave the chat a new lifecycle: its check-ins and routines follow it.
      if (state === "completed" && resetsChat(request.text))
        service.reminders
          ?.followChat?.(conversation.id, { at: Date.parse(request.createdAt) })
          .catch((e) => console.warn("Chat rebind failed:", e?.message));
      // The chat's first reply lets its agent name it (generated-titles.js).
      if (state === "completed")
        titleAfterReply(service, conversation, request, {
          ...attempt,
          runtimeRunId: runId,
        }).catch(() => {});
    } catch {
      /* Unavailable evidence cannot prove an execution outcome. */
    }
    await settleUnreviewable(service, attempt, conversation);
  }
}
