import React from "react";
import { connectionsRoutePath } from "../connections/routes.js";
import "./agent-run-state.css";
import StatusDot from "../../components/StatusDot.jsx";
import { assistantCopy } from "../../lib/i18n/messages/assistants.js";
import { agentRunStepsCopy as copy } from "../../lib/i18n/messages/agent-run-steps.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { stalledMinutes, useNow } from "./run-steps.js";

const tones = { running: "working", done: "ok", failed: "error" };
export const toolName = (step) => copy.tools[step.tool] || copy.tool(step.tool || "?");
const stepName = (step) =>
  step.kind === "thinking"
    ? copy.thinking
    : step.kind === "fallback"
      ? copy.fallback
      : toolName(step);

// What the turn does now: the running tool with its title, or the phase. An exec
// approval waits for a person and a compaction summarises the chat, not the model.
function phaseText(view) {
  if (view.phase === "retrying")
    return copy.retrying(view.retry?.attempt, view.retry?.of);
  if (view.phase === "tool") {
    const step = view.steps.findLast((s) => s.kind === "tool" && s.state === "running");
    if (step) return step.label ? `${toolName(step)} · ${step.label}` : toolName(step);
    return copy.phase.tool;
  }
  return copy.phase[view.phase] || copy.phase.model;
}

/**
 * One advisor model's answer of a Mixture of Agents turn: its number and model, the
 * answer behind a disclosure (server run-steps.js keeps it, capped).
 */
// What failed, in the owner's words: never Hermes's own note (server run-steps.js).
function failureText(failure) {
  const status = /^http-(\d{3})$/.exec(failure || "")?.[1];
  if (status) return copy.advisorFailure.http(status);
  return copy.advisorFailure[failure] || copy.advisorFailure.error;
}

function AdvisorStep({ step }) {
  return (
    <li className="assistant-run-step assistant-run-advisor" data-state={step.state}>
      <StatusDot tone={tones[step.state]} className="assistant-run-step-dot" />
      <details className="assistant-run-advisor-answer">
        <summary className="assistant-run-step-name">
          {copy.advisor(step.advisor)}
          {step.model && (
            <span className="assistant-run-step-label"> · {step.model}</span>
          )}
        </summary>
        {step.state === "failed" ? (
          <p className="assistant-run-advisor-output">{failureText(step.failure)}</p>
        ) : (
          <p className="assistant-run-advisor-output">{step.output}</p>
        )}
        <p className="assistant-run-advisor-note">{copy.advisorFallback}</p>
      </details>
      <span className="assistant-run-step-state">{copy.state[step.state]}</span>
    </li>
  );
}

/**
 * The state of a chat's latest turn below its messages, for the owner's and a user's
 * chat: the attempt's status, while it runs its live steps (collapsed, the newest
 * last), a turn that hears nothing from the model with Stop and Try again, a turn
 * of unknown outcome (`explainUncertain` says why; `onRecover` reviews it, and
 * `resumesWork` says whether the agent may continue it after that restart), why a
 * failed turn ended, and a hint when the chat grew very long. `compacting` also shows
 * a summary the person asked for outside a turn ("memory" while its memory step runs
 * first), `compactOutcome` how one ended that outlived its request, and
 * `memoryNotSaved` that its memory step saved nothing (server long-chats.js).
 * a chat that began on another model family shows `modelHint` with New chat and
 * Dismiss (`modelHintActions`, useModelHint). `onStop`, `onRetry`, `onRecover` and
 * `longChatActions` (useLongChat) are null where the chat cannot act.
 */
export default function AgentRunState({
  attempt,
  shownAttempt,
  active,
  uncertain,
  compacting,
  compactOutcome,
  memoryNotSaved = false,
  steps,
  longChat,
  longChatActions = null,
  modelHint = false,
  modelHintActions = null,
  busy,
  onStop,
  onRetry,
  awaiting,
  explainUncertain = false,
  onRecover,
  resumesWork = false,
}) {
  const running = Boolean(active && !uncertain);
  const view = running && !compacting ? steps : null;
  // A finished turn keeps its steps, collapsed under its state (AGENTPIER-440 U8).
  const finished = !view && !compacting && steps?.ended ? steps : null;
  const listed = view || finished;
  // Re-renders while it runs; a new frame re-renders at once, so read the clock here.
  useNow(Boolean(view));
  const stalled = stalledMinutes(view, Date.now());
  const failure = !active && attempt?.state === "failed" ? attempt.failure : null;
  const outcome = [
    copy.compactOutcome[compactOutcome],
    memoryNotSaved && copy.compactOutcome.memoryNotSaved,
  ].filter(Boolean);
  return (
    <>
      {(attempt || compacting) && (
        <p
          role="status"
          className={`assistant-note assistant-run-state${running || compacting ? " working" : ""}`}
          data-compacting={compacting || undefined}
          data-phase={view?.phase}
        >
          {(running || compacting) && (
            <StatusDot tone="working" pulse className="assistant-run-dot" />
          )}
          {compacting === "memory"
            ? assistantCopy.compaction.memory
            : compacting
              ? assistantCopy.compaction.running
              : view
                ? phaseText(view)
                : assistantCopy.status[shownAttempt.state]}
        </p>
      )}
      {listed && listed.steps.length > 0 && (
        <details className="assistant-run-steps">
          <summary>{copy.stepCount(listed.steps.length + listed.omitted)}</summary>
          <ol aria-label={copy.steps}>
            {listed.omitted > 0 && (
              <li className="assistant-run-step omitted">
                {copy.earlier(listed.omitted)}
              </li>
            )}
            {listed.steps.map((step) =>
              step.kind === "advisor" ? (
                <AdvisorStep key={step.id} step={step} />
              ) : (
                <li key={step.id} className="assistant-run-step" data-state={step.state}>
                  <StatusDot
                    tone={tones[step.state]}
                    className="assistant-run-step-dot"
                  />
                  <span className="assistant-run-step-name">
                    {stepName(step)}
                    {step.label && (
                      <span className="assistant-run-step-label"> · {step.label}</span>
                    )}
                  </span>
                  <span className="assistant-run-step-state">
                    {copy.state[step.state]}
                  </span>
                </li>
              ),
            )}
          </ol>
        </details>
      )}
      {stalled > 0 && (
        <div className="assistant-notice assistant-run-stalled" role="status">
          <p>{copy.stalled(stalled)}</p>
          {onStop && (
            <>
              <p>{copy.stalledHint}</p>
              <div className="assistant-run-actions">
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={onStop}
                >
                  {assistantCopy.stopShort}
                </button>
                {onRetry && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={onRetry}
                  >
                    {commonCopy.retry}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {awaiting && <p className="assistant-notice">{assistantCopy.unconfirmed}</p>}
      {uncertain && explainUncertain && (
        <p className="assistant-notice">
          {attempt.reviewedAt ? assistantCopy.reviewed : assistantCopy.uncertain}
        </p>
      )}
      {uncertain && !attempt.reviewedAt && onRecover && (
        <div className="assistant-notice">
          <p>
            {resumesWork
              ? assistantCopy.recoverNoticeResumes
              : assistantCopy.recoverNotice}
          </p>
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={onRecover}
          >
            {assistantCopy.recover}
          </button>
        </div>
      )}
      {failure && (
        <div className="assistant-notice assistant-run-failure" data-failure={failure}>
          <p>{copy.refusedTurn[failure] || copy.timedOut}</p>
          {failure === "provider" && (
            <>
              {attempt.failureMessage && (
                <p className="assistant-run-failure-detail">{attempt.failureMessage}</p>
              )}
              <p>
                <a href={connectionsRoutePath({ section: "models" })}>
                  {copy.openModelAccess}
                </a>
              </p>
            </>
          )}
          {onRetry && (
            <div className="assistant-run-actions">
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={onRetry}
              >
                {commonCopy.retry}
              </button>
            </div>
          )}
        </div>
      )}
      {outcome.length > 0 && !compacting && (
        <p className="assistant-notice assistant-compact-outcome" role="status">
          {outcome.join(" ")}
        </p>
      )}
      {longChat && !active && !compacting && (
        <div className="assistant-notice assistant-long-chat" role="status">
          <p>{copy.longChat}</p>
          {longChatActions && (
            <div className="assistant-run-actions">
              <button
                type="button"
                className="button primary"
                disabled={busy || longChatActions.busy}
                onClick={longChatActions.summarise}
              >
                {copy.summarise}
              </button>
              <button
                type="button"
                className="button secondary"
                disabled={busy || longChatActions.busy}
                onClick={longChatActions.dismiss}
              >
                {copy.dismiss}
              </button>
            </div>
          )}
        </div>
      )}
      {modelHint && modelHintActions && !active && !compacting && (
        <div className="assistant-notice assistant-model-hint" role="status">
          <p>{copy.modelHint}</p>
          <div className="assistant-run-actions">
            <button
              type="button"
              className="button primary"
              disabled={busy || modelHintActions.busy}
              onClick={modelHintActions.newChat}
            >
              {copy.modelHintNewChat}
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={busy || modelHintActions.busy}
              onClick={modelHintActions.dismiss}
            >
              {copy.modelHintDismiss}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
