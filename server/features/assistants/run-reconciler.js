import { settleUnreviewable } from "./attempt-recovery.js";
import {
  adoptable,
  adoptResumed,
  forgetResumes,
  resumeOverdue,
} from "./resume-adoption.js";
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
// `/new <model>`: the one word after it, when it is no `default`.
const newModel = (text) => {
  const named = /^\/new\s+(\S+)$/i.exec(typeof text === "string" ? text.trim() : "");
  return named && named[1].toLowerCase() !== "default" ? named[1].toLowerCase() : null;
};
// Whether the session now runs the model `/new <model>` named: its id, or
// `provider/id`. An alias or another spelling proves nothing.
const switchedTo = (session, named) => {
  const model = typeof session?.model === "string" ? session.model.toLowerCase() : "";
  const provider =
    typeof session?.modelProvider === "string" ? session.modelProvider.toLowerCase() : "";
  return !!model && (named === model || (!!provider && named === `${provider}/${model}`));
};
// OpenClaw 2026.11.13 ends the run of a reset command with "session changed before
// sessions.send" (SessionMutationAuthorizationChangedError) once the command itself
// rotated the session it was authorized against: the reset took effect, and the
// chat's next turn reads the new lifecycle (the heartbeat contract pins both). That
// counts as completed for the bare commands, and for `/new <model>` once the session
// (`session`, its `sessions.describe` row) runs that model. Any other command with
// more text keeps its failure, so the owner sees it and sends again.
export const resetRotated = (request, result, session = null) =>
  result?.status === "error" &&
  /SessionMutationAuthorizationChangedError|session changed before sessions\.send/.test(
    String(result.error || ""),
  ) &&
  (bareReset(request?.text) ||
    (!!newModel(request?.text) && switchedTo(session, newModel(request?.text))));
// Whether the failure of a `/new <model>` run may be its rotation (resetRotated):
// only then is the session described.
const rotatedModel = (request, result) =>
  !!newModel(request?.text) && result?.status === "error";
export async function reconcileRuns(service) {
  // The shared host, or a Hermes agent's own set: each run asks the runtime of its
  // chat's session, and only while that runtime takes calls.
  if (service.closed) return;
  const unresolved = service.ledger.unresolved();
  forgetResumes(service, new Set(unresolved.map((a) => a.id)));
  for (const listed of unresolved) {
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
      const rotated =
        !stalled &&
        resetRotated(
          request,
          result,
          rotatedModel(request, result)
            ? (await sessions.describe({ key: conversation.runtimeSessionKey }))?.session
            : null,
        );
      const state = stalled ? "failed" : rotated ? "completed" : terminalState(result);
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
      // OpenClaw's resume of a turn a restart interrupted (resume-adoption.js).
      else if (!(await adoptResumed(service, attempt, conversation, sessions))) {
        const key = conversation.runtimeSessionKey;
        const overdue = resumeOverdue(service, attempt, key);
        // While a resume may still come, the turn stays as it is.
        const waiting = !overdue && adoptable(service, attempt, key);
        const described = await sessions.describe({ key });
        // No resume came: a run the restart ended is interrupted, for the owner's review.
        if (overdue && ["accepted", "running"].includes(attempt.state))
          service.ledger.transition(
            attempt.id,
            "interrupted",
            {},
            { from: attempt.state },
          );
        // Only from the state this pass saw: a turn acknowledged or confirmed while
        // it awaited the Gateway stays live (the bridge refuses tools without one).
        else if (!waiting && described.session?.subagentRunState === "interrupted")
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
