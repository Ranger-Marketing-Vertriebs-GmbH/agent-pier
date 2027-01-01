import { noteLaunch } from "./resume-adoption.js";
import { assistantProblem, validateSendInput } from "./assistant-validation.js";
import { memberLevel } from "../users/user-access.js";
import { plainTurnText } from "./plain-turn-text.js";
import { titleFromTurn } from "./chat-titles.js";
import { chatProblem } from "./agent-chats.js";
import { confirmFromAck } from "./run-confirmation.js";
import { memoryStep } from "./memory-write-policy.js";
import { admittingOn, agentDegradedOn, noteRefusalOn } from "./agent-admission.js";
import { hostConnection, runtimeFor } from "./runtimes/runtime-for.js";
import { acceptingChat, redirectedTo } from "./chat-successor.js";
import { recordFamily } from "./model-hints.js";

/**
 * Why the Gateway refused a turn before running it, or null when it may run it: an
 * agent it has not admitted ("degraded", or "starting" while `admitting(refusal)`,
 * agents.admitting; agent-admission.js) or another answer that it did nothing
 * ("refused"). Only such an answer is definite; a timeout or a lost connection
 * leaves the outcome open (AGENTPIER-238).
 */
export function sendRefusal(error, admitting = () => false) {
  if (!error?.answered) return null;
  const refusal = error.admissionRefusal;
  if (refusal) return admitting(refusal) ? "starting" : "degraded";
  if (error.code === "INVALID_REQUEST") return "refused";
  return error.code === "UNAVAILABLE" && error.retryable === false ? "refused" : null;
}

function usersAgent(service, conversation) {
  try {
    return Boolean(service.store.getAssistant(conversation.assistantId).userAccess);
  } catch {
    return false;
  }
}

// A person's own message (the owner's, a user's or one through Telegram), not a
// delivery AgentPier sends on its own (results, follow-ups, goal turns).
export const personsMessage = (context) =>
  ["owner", "user", "telegram"].includes(context?.kind) &&
  !context.goal &&
  !context.result &&
  !context.actor;

/**
 * Refuses a chat that takes no turns. A deleted or disabled user's chat, or one of a
 * user who left the agent, takes none: not from her Telegram bot, a reminder or
 * anything else. Nor does the owner's chat on a shared agent that has since become a
 * user's own agent. An archived chat is read-only until it is restored
 * (chat-removal.js).
 */
export function refuseClosedChat(service, conversation) {
  const agent = service.store.getAssistant(conversation.assistantId);
  if (
    conversation.userReleased ||
    conversation.deletedUser ||
    (typeof conversation.userId === "string"
      ? !memberLevel(agent, conversation.userId) ||
        service.userActive?.(conversation.userId) === false
      : agent.userAccess?.mode === "own")
  )
    throw assistantProblem("notFound", 404);
  if (conversation.archivedAt) throw chatProblem("CHAT_ARCHIVED");
}

/**
 * One owner (or Telegram, or internal) turn of an AgentPier conversation, admitted by
 * the caller: the request is accepted in the ledger together with its trusted context
 * and staged attachments, then delivered once through `sessions.send`. A retry with
 * the same client request id returns the accepted request and never sends again.
 * A turn for a chat a model switch replaced goes to its successor (chat-successor.js),
 * unless a chat along that line accepted it already; a delivery that is no person's
 * own message gets a note there.
 */
export async function sendTurn(service, conversationId, input, trustedContext) {
  validateSendInput(input);
  const target = redirectedTo(service.store, conversationId);
  if (target) {
    // A chat along the line that accepted it already keeps it (acceptingChat).
    const holder = acceptingChat(
      service.store,
      service.ledger,
      conversationId,
      input.clientRequestId,
    );
    if (holder !== conversationId) {
      // One note per delivery: a retry keeps the first (memory-notes.js).
      if (!holder && !personsMessage(trustedContext))
        service.memoryNotes.record({
          key: `redirected:${input.clientRequestId}`,
          conversationId: target,
          reason: "redirected",
        });
      return sendTurn(service, holder ?? target, input, trustedContext);
    }
  }
  const conversation = service.store.getConversation(conversationId);
  const context = {
    ...trustedContext,
    // A user's agent never leads a team (user-agent-lock.js), whoever writes to it.
    teamAllowed:
      ["owner", "telegram"].includes(trustedContext.kind) &&
      !usersAgent(service, conversation) &&
      (input.teamAllowed === true ||
        (trustedContext.kind === "owner" && /^\/team\s+\S/.test(input.text))),
  };
  const existing = service.ledger
    .requests(conversationId)
    .find((r) => r.clientRequestId === input.clientRequestId);
  if (existing) {
    const request = service.ledger.accept(conversationId, input);
    service.attachments.claim(conversationId, input.attachments, request.id, true);
    service.teams?.store.recordContext(request.id, context);
    return { request, attempt: service.ledger.attemptFor(request.id) };
  }
  refuseClosedChat(service, conversation);
  service.requireReady(service.store.getAssistant(conversation.assistantId));
  // When the person wrote it: a message first queued before a summary's notice
  // showed (and edited since) keeps that notice (long-chats.js settle).
  const queued = service.queued?.get(conversationId);
  const writtenAt =
    queued?.state === "sending" && queued.clientRequestId === input.clientRequestId
      ? Date.parse(queued.createdAt)
      : (service.now?.() ?? Date.now());
  if (
    service.ledger
      .pending()
      .some(
        (a) => service.ledger.getRequest(a.requestId).conversationId === conversationId,
      ) ||
    // The chat's history is being summarised on request (long-chats.js), which lets
    // only its own memory step through.
    (service.longChats?.compacting(conversationId) &&
      !(memoryStep(trustedContext) && service.longChats.savingMemory(conversationId)))
  )
    throw assistantProblem("active", 409);
  service.teams?.assertMemberTurn(conversation.assistantId, context);
  // An agent the running Gateway refused takes no turn until it restarts.
  const agent = service.store.getAssistant(conversation.assistantId);
  if (agentDegradedOn(service.runtime, agent.runtimeAgentId))
    throw assistantProblem("agentDegraded", 503);
  await service.config.apply(conversation.assistantId);
  recordFamily(service, conversation);
  service.teams?.assertMemberTurn(conversation.assistantId, context);
  // Applied while the write guard was still missing: the turn runs read-only.
  const readOnly = !!service.config.writeGuardPending?.(
    service.store.getAssistant(conversation.assistantId),
  );
  const accept = () => {
    const request = service.ledger.accept(conversationId, input);
    service.attachments.claim(conversationId, input.attachments, request.id);
    service.teams?.store.recordContext(request.id, context);
    return { request, attempt: service.ledger.recordAttempt(request.id) };
  };
  const { request, attempt } = (service.teams?.store || service.attachments).transaction(
    accept,
  );
  // The chat list orders chats by their latest turn and names them after their first
  // (agent-chats.js, chat-titles.js).
  service.store.updateConversation(conversationId, {
    lastActivityAt: new Date(service.now?.() ?? Date.now()).toISOString(),
  });
  titleFromTurn(service, conversation, context);
  service.longChats?.settle(conversationId, writtenAt);
  // The reconciler leaves an attempt alone while its send is under way.
  const sending = (service.sending ??= new Set());
  sending.add(attempt.id);
  const generation = service.runtime.generationId ?? null;
  // The Gateway start the turn goes to: a later one may resume it (resume-adoption.js).
  noteLaunch(service, attempt.id, generation);
  try {
    // A user's chat (web, her Telegram bot, queued) never sends OpenClaw commands,
    // and its files are announced as hers.
    const byUser = typeof conversation.userId === "string";
    const delivered = await service.attachments.delivery(
      byUser ? { ...request, text: plainTurnText(request.text) } : request,
      conversation.assistantId,
      { byUser },
    );
    // What the person changed on the chat's cards since the agent last saw them.
    const cards = cardNote(service, request, conversation);
    const turn = cards
      ? { ...delivered, message: `${delivered.message}\n\n${cards.note}` }
      : delivered;
    // Its connection, as the send and a retry after reopening go out on it alone.
    const sessions = runtimeFor(agent, service.runtime).sessions.on(
      hostConnection(service.runtime, agent),
    );
    const key = conversation.runtimeSessionKey;
    // OpenClaw acknowledges a send before it starts the run, so an acknowledgement
    // that arrives after the timeout proves the run (run-confirmation.js).
    const onLate = (ok) => {
      if (ok) confirmFromAck(service, attempt.id);
    };
    const send = () => sessions.send({ key, turn, idempotencyKey: attempt.id, onLate });
    // OpenClaw's maintenance may have archived the session natively; such a refusal
    // comes before any run, so the reopened chat takes the same turn.
    const sent = await send().catch(async (error) => {
      if (!(await sessions.reopenRefused({ key, error }))) throw error;
      return send();
    });
    service.ledger.transition(attempt.id, "accepted", { runtimeRunId: sent.runId });
    if (cards) service.cards.delivered(cards);
  } catch (error) {
    noteRefusalOn(service.runtime, error);
    const failure = sendRefusal(error, (refusal) =>
      admittingOn(service.runtime, refusal),
    );
    const code = typeof error?.code === "string" ? error.code : "UNKNOWN";
    // A refusal before any run ends the turn; its code is logged, never its text.
    if (failure) {
      console.warn(`Assistant Gateway refused a turn (${code}, ${failure}).`);
      service.ledger.transition(attempt.id, "failed", { failure, code });
    } else
      // A busy Gateway may run a turn whose acknowledgement timed out: its own
      // evidence of the run confirms it later (run-confirmation.js). The send keeps
      // the client's short timeout, so the admission lock is never held long.
      service.ledger.transition(
        attempt.id,
        "uncertain",
        code === "TIMEOUT" ? { unconfirmed: "send", generation, code } : { code },
      );
  } finally {
    sending.delete(attempt.id);
  }
  service.changed({ conversationId });
  return {
    request: service.ledger.getRequest(request.id),
    attempt: service.ledger.getAttempt(attempt.id),
    ...(readOnly ? { readOnly } : {}),
  };
}

// The card note of this turn (agent-cards.js), recorded before the send so the
// history leaves it out; null without changed cards. A failure leaves the turn as is.
function cardNote(service, request, conversation) {
  try {
    const found = service.cards?.turnNote(conversation.id);
    if (found) service.cards.noted(request, conversation, found.note);
    return found ?? null;
  } catch (error) {
    console.error("Agent card note failed:", error?.message);
    return null;
  }
}
