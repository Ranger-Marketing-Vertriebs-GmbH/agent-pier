// How AssistantService follows its Gateway: runtime status changes and the chat
// events of the current connection (streamed replies, finished runs, generated
// images). Extracted from assistant-service.js; `service` is the AssistantService.
import { confirmFromEvent } from "./run-confirmation.js";
import { noteResumeRun } from "./resume-adoption.js";
import { admissionDoneOn } from "./agent-admission.js";
import { keepOpenDue } from "./chat-reconcile.js";
import { compilerFor, hostConnection, runtimeFor } from "./runtimes/runtime-for.js";

/** The runtime status listener: readiness, failures and maintenance. */
export function runtimeStatusHandler(service) {
  return (state) => {
    if (service.maintenance) {
      // A maintenance restart replaces the client while readiness is absorbed
      // here, so subscriptions follow it now; leaving maintenance resyncs.
      if (state.availability === "ready") service.bindGateway();
      service.lastAvailability = state.availability;
      service.events.publish({ type: "runtime", ...state });
      return;
    }
    // Outstanding attempts become uncertain; clients only refetch on change.
    if (state.availability === "failed") {
      service.markOutstandingUnknown();
      service.changed();
    }
    service.events.publish({ type: "runtime", ...state });
    const becameReady =
      state.availability === "ready" && service.lastAvailability !== "ready";
    service.lastAvailability = state.availability;
    if (becameReady) {
      service.config.reset?.();
      service.bindGateway();
      service.gatewayEvents.ready();
      service.accounts
        ?.list()
        .then(() => service.changed())
        .catch(() => {});
      // A reconnect re-subscribes every session at once; a pass that started on
      // the previous connection must not absorb this one.
      service.sessionFailures.clear();
      // Once the Gateway admitted or refused its agents (agent-admission.js), the
      // list shows the refused ones and every chat subscribes again at once: one
      // refused while its agent was still being admitted is no session fault, and a
      // native keep that failed meanwhile goes again (chat-reconcile.js).
      const connection = hostConnection(service.runtime);
      admissionDoneOn(service.runtime).then((waited) => {
        if (connection !== hostConnection(service.runtime) || service.maintenance) return;
        service.changed();
        if (!waited) return;
        service.sessionFailures.clear();
        keepOpenDue(service);
        (service.reconciling || Promise.resolve())
          .catch(() => {})
          .then(() => service.reconcile())
          .catch(() => {});
      });
      // The start compiled the store; a level a lost apply left pending is checked.
      service.shellChanges.retry({ force: true }).catch(() => {});
      (service.reconciling || Promise.resolve())
        .catch(() => {})
        .then(() => service.reconcile())
        .catch(() => {});
    }
  };
}

/**
 * Subscribes to the run events of the current connection (the runtime port's events,
 * runtimes/agent-runtime.js): streamed reply deltas for the open chat, reconciliation
 * after a run ends and the images a run left behind. The reply text (chat-stream.js)
 * and the steps (run-steps.js) are read from the event's normalized `reply` and
 * `step`.
 */
export function bindChatEvents(service) {
  service.unsubscribe?.();
  // A new connection starts every run with a snapshot; old baselines are stale.
  service.chatStreams.clear();
  service.feeds?.clearRuns();
  // The runs no attempt knows are heard of anew on each connection (resume-adoption.js).
  service.resumeRuns?.clear();
  service.unknownRuns?.clear();
  service.runSteps.reconnected();
  service.unsubscribe = runtimeFor(null, service.runtime).events.subscribe(
    chatEventListener(service),
  );
}

/**
 * The chat path's listener for one run event of any runtime: the shared host's
 * connection (bindChatEvents) or a Hermes agent's own set (own-process-agents.js).
 */
export function chatEventListener(service) {
  return (event) => {
    const { runId } = event;
    if (!event.sessionKey) return;
    // The session key is indexed: every streamed delta looks its chat up.
    const conversation = service.store.conversationOfSession(event.sessionKey);
    // A routine's own run session may leave images too (generated-images.js).
    if (!conversation) return service.generatedImages.observeRun(event);
    // The runtime's guess at the next message, for the composers (chat-suggestions.js).
    if (event.kind === "suggestion")
      return service.suggestions?.offer(conversation, event.suggestion);
    if (runId) service.suggestions?.follow(conversation.id, runId);
    // Any frame of the turn's run proves a send whose acknowledgement was lost.
    confirmFromEvent(service, conversation, event);
    // A run no attempt knows may be OpenClaw's resume of an interrupted turn; each
    // run is looked at once (resume-adoption.js).
    const seen = (service.unknownRuns ??= new Set());
    if (runId && !seen.has(runId)) {
      seen.add(runId);
      if (seen.size > 256) seen.delete(seen.values().next().value);
      noteResumeRun(service, event.sessionKey, runId);
    }
    // Its live steps, and any frame at all as a sign of life (run-steps.js).
    publishSteps(service, conversation, event);
    // A wiki tool call that ended may have changed the agent's memory wiki (only the
    // shared host's agents keep one: its compiler names the tools).
    if (
      event.step?.type === "tool" &&
      event.step.phase === "end" &&
      compilerFor(null).wikiChangedBy?.(event.step.name)
    )
      service.onWikiChange?.(conversation.assistantId);
    // An agent's own memory search ended: a moment to check, without waking a model,
    // whether embeddings still answer (semantic-memory-wiring.js).
    if (
      event.step?.type === "tool" &&
      event.step.phase === "end" &&
      event.step.name === "memory_search"
    )
      service.onMemorySearch?.();
    // Only a run's first frame carries the whole reply; later ones carry what was
    // appended. The chat's live feed always holds the reply so far.
    const text = event.kind === "text" ? service.chatStreams.delta(event) : undefined;
    if (text !== undefined) service.feeds?.stream(conversation.id, runId, text);
    if (["finished", "aborted", "failed"].includes(event.kind)) {
      service.chatStreams.end(runId);
      service.runSteps.end(runId);
      // Why it failed, for its turn (run-reconciler.js); kept for a few runs only.
      if (event.kind === "failed" && event.reason === "timeout") {
        const failures = (service.runFailures ??= new Map());
        failures.set(runId, "timeout");
        if (failures.size > 64) failures.delete(failures.keys().next().value);
      }
      // A reply that ended the run while the stall guard aborted it is no stall.
      if (event.kind === "finished" && service.runFailures?.get(runId) === "stalled")
        service.runFailures.delete(runId);
      service.feeds?.endRun(conversation.id, runId);
      // The run's tokens and cost show in its chat and on its agent (agent-usage.js).
      service.onUsageChange?.(conversation);
      // A run ending is activity, also one AgentPier did not send: a reminder, routine
      // or check-in delivered into the main chat (owner-privacy.js, agent-chats.js).
      // A released user's chat keeps no record of its use.
      if (!conversation.userReleased)
        service.store.updateConversation(conversation.id, {
          lastActivityAt: new Date(service.now?.() ?? Date.now()).toISOString(),
        });
      // Only this chat and those with work underway are read again (chat-reconcile.js).
      service.reconcile({ full: false, chats: [conversation.id] }).catch(() => {});
      // An image_generate completion leaves its images here (generated-images.js);
      // a released user's files went with her and are never copied back.
      if (!conversation.userReleased)
        service.generatedImages.observe(conversation).catch(() => {});
    }
  };
}

// A run's steps go to its chat when they change, and at most every `aliveMs` while
// only signs of life arrive (thinking, a long reply), so the chat's quiet time stays
// true without a frame per token.
const aliveMs = 15000;
function publishSteps(service, conversation, event) {
  const observed = service.runSteps.observe(event);
  if (!observed) return;
  const now = service.now?.() ?? Date.now();
  const sent = (service.stepsSent ??= new Map());
  const last = sent.get(observed.runId);
  if (!observed.changed && last !== undefined && now - last < aliveMs) return;
  sent.delete(observed.runId);
  sent.set(observed.runId, now);
  if (sent.size > 64) sent.delete(sent.keys().next().value);
  service.feeds?.steps(
    conversation.id,
    observed.runId,
    service.runSteps.view(observed.runId),
  );
}
