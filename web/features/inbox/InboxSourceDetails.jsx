import React, { useState } from "react";
import api from "../../lib/api.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import { inboxCopy as copy } from "../../lib/i18n/messages/inbox.js";
import { assistantWorkflowCopy } from "../../lib/i18n/messages/assistant-workflows.js";
import NativeRequest from "../requests/NativeRequest.jsx";
import useSessionRequests from "../requests/useSessionRequests.js";
import GateDecision, { availableGateActions } from "../pipelines/GateDecision.jsx";
import { failReasonLabel } from "../pipelines/run-codes.js";
import { blockedMemberNames } from "../pipelines/run-action-request.js";
import { pipelineCopy } from "../../lib/i18n/messages/pipelines.js";
import { stageName } from "../pipelines/run-stages.js";
import RunSpec from "../pipelines/RunSpec.jsx";
import { RiskGateItems } from "../pipelines/RiskGate.jsx";
import { OwnerQuestion } from "../pipelines/Verdict.jsx";
import AssistantActionApprovals from "../assistants/AssistantActionApprovals.jsx";
import TeamCodingRequests from "../assistants/TeamCodingRequests.jsx";
import TeamProposalCard from "../assistants/TeamProposalCard.jsx";
import MemoryReviewCard from "../assistants/MemoryReviewCard.jsx";
import useMemoryReviews from "../assistants/useMemoryReviews.js";
import useAssistants from "../assistants/useAssistants.js";
import useAssistantFeature from "../assistants/useAssistantFeature.js";
import useTeamActions from "../assistants/useTeamActions.js";
import CraftQuestion from "../craft/CraftQuestion.jsx";
import QuestionCard from "../assistants/QuestionCard.jsx";
import InboxStale from "./InboxStale.jsx";

// Each source's own card, fed from the live topic (or the endpoint) the source's page
// reads and answered through the endpoint it answers with, so a decision made
// elsewhere shows at once. `done()` re-reads the inbox afterwards; the live `inbox`
// topic would bring the change too.

const loading = (
  <p className="loading" role="status">
    {copy.loading}
  </p>
);

/** A native CLI question or approval, as in the session's chat. */
export function InboxRequestDetail({ item, navigate, done }) {
  const sessionId = item.source.id;
  const resource = useSessionRequests(sessionId);
  if (resource.error && !resource.data) return <ErrorMessage error={resource.error} />;
  if (!resource.data) return loading;
  const request = resource.data.requests.find((entry) => entry.id === item.id);
  if (!request) return <InboxStale type={item.type} id={item.id} />;
  const note = item.escalation?.note;
  return (
    <section className="native-requests inbox-card">
      {note && (
        <p className="inbox-escalation-note">
          <strong>
            {assistantWorkflowCopy.escalation.note(item.escalation.agentName)}
          </strong>
          <br />
          {note}
        </p>
      )}
      <NativeRequest
        request={request}
        updated={(result) => {
          resource.update(result);
          done();
        }}
        openTerminal={() => navigate({ view: "workspace", sessionId, mode: "terminal" })}
      />
    </section>
  );
}

/**
 * A question an agent asks while its turn waits, as in the agent's chat: the item
 * carries the questions, the chat's own route takes the answer. The item leaves the
 * live `inbox` topic once the agent has its answer or stops waiting.
 */
export function InboxAgentQuestionDetail({ item, done }) {
  return (
    <section className="inbox-card">
      <QuestionCard
        conversationId={item.conversationId}
        question={{ id: item.id, questions: item.questions, expiresAt: item.expiresAt }}
        onAnswered={done}
      />
    </section>
  );
}

/** A question waits in a CLI session or, asked by an agent, in the agent's chat. */
export function InboxQuestionDetail(props) {
  return props.item.source?.kind === "agent" ? (
    <InboxAgentQuestionDetail {...props} />
  ) : (
    <InboxRequestDetail {...props} />
  );
}

/** A pipeline run waiting at its current stage, decided as in the run detail. */
export function InboxGateDetail({ item, done }) {
  // Follows the run's live topic, which answers a deleted run as `{ run: null }`.
  const resource = useLiveTopic(`pipeline.run:${item.id}`);
  const feedback = useState("");
  if (resource.error && !resource.data) return <ErrorMessage error={resource.error} />;
  const run = resource.data?.run;
  if (run === null) return <InboxStale type={item.type} id={item.id} />;
  if (!run) return loading;
  const node = run.nodes?.find((n) => n.id === run.currentNodeId);
  if (run.status !== "awaiting-human" || !node)
    return <InboxStale type={item.type} id={item.id} />;
  return (
    <section className="inbox-card inbox-gate">
      <p className="inbox-gate-stage">
        <strong>{stageName(node)}</strong>
        {node.failReason && <span> · {failReasonLabel(node.failReason)}</span>}
      </p>
      {node.kind === "parallel" && node.failReason === "members-blocked" && (
        <p>{pipelineCopy.blockedMembers(blockedMemberNames(run, node).join(", "))}</p>
      )}
      {run.task && <p className="inbox-gate-task">{run.task}</p>}
      {node.failReason === "risk-gate" && (
        <RiskGateItems gate={node.riskGate} detail={node.failDetail} />
      )}
      <OwnerQuestion verdict={node.verdict} />
      <RunSpec run={run} refresh={resource.written} />
      {availableGateActions(run).length ? (
        <GateDecision
          run={run}
          node={node}
          feedback={feedback}
          refresh={async () => {
            await resource.written();
            done();
          }}
        />
      ) : (
        <p className="assistant-note">{copy.gateElsewhere}</p>
      )}
    </section>
  );
}

/**
 * A Craft Anything rebuild's question or approval, from the rebuild's live topic
 * (`{ rebuild: null }` once it is gone). Answered here, on the rebuild's page or by
 * auto mode, it no longer waits.
 */
export function InboxCraftDetail({ item, done }) {
  const rebuildId = item.source.id;
  const questionId = item.id.slice(rebuildId.length + 1);
  const resource = useLiveTopic(`craft.rebuild:${rebuildId}`);
  // The item answered elsewhere in the meantime (the detail stays for the next item).
  const [goneId, setGoneId] = useState(null);
  const gone = goneId === item.id;
  if (resource.error && !resource.data) return <ErrorMessage error={resource.error} />;
  const rebuild = resource.data?.rebuild;
  const question = rebuild?.questions?.find((q) => q.id === questionId);
  if (gone || rebuild === null || (rebuild && !question))
    return <InboxStale type={item.type} id={item.id} />;
  if (!rebuild) return loading;
  return (
    <section className="inbox-card">
      <CraftQuestion
        key={question.id}
        rebuildId={rebuildId}
        question={question}
        onAnswered={async () => {
          await resource.written();
          done();
        }}
        onGone={() => {
          setGoneId(item.id);
          done();
        }}
      />
    </section>
  );
}

/** An agent's request: shell and SSH commands, coding, memory and member grants. */
export function InboxActionDetail({ item, done }) {
  const assistantId = item.source.id;
  // The agent's live `agent.actions` topic: a decision made elsewhere shows at once.
  const resource = useLiveTopic(`agent.actions:${assistantId}`);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  if (resource.error && !resource.data)
    return <p className="assistant-note">{copy.unavailable}</p>;
  if (!resource.data) return loading;
  const action = (resource.data.actions || []).find(
    (a) => a.id === item.id && a.state === "awaiting_approval",
  );
  if (!action) return <InboxStale type={item.type} id={item.id} />;
  // As useAssistantActions decides in the agent's chat (with a hook proposal's
  // edited rights in `extra`).
  const decide = async (a, decision, extra = {}) => {
    setError("");
    setBusy(true);
    try {
      await api(`/assistant-actions/${encodeURIComponent(a.id)}/decision`, "POST", {
        ...extra,
        revision: a.revision,
        decision,
      });
    } catch (e) {
      setError(e.message);
    } finally {
      // Busy until the agent's push shows the decision.
      await resource.written();
      setBusy(false);
      done();
    }
  };
  return (
    <section className="inbox-card">
      {action.teamId && action.payload?.action === "coding_start" ? (
        <>
          <ErrorMessage error={error} />
          <TeamCodingRequests actions={[action]} busy={busy} onDecide={decide} />
        </>
      ) : (
        <AssistantActionApprovals
          actions={[action]}
          error={error}
          decide={decide}
          assistantId={assistantId}
        />
      )}
    </section>
  );
}

/** A lead agent's team proposal, as in the lead's chat. */
export function InboxTeamDetail({ item, done }) {
  const { enabled, loading: switching } = useAssistantFeature();
  const { teams, error: loadError, offline } = useAssistants();
  const { busy, error, act } = useTeamActions();
  // Agents switched off, or their list cannot be read: the proposal cannot be shown.
  if ((!enabled && !switching) || (!teams && (loadError || offline)))
    return <InboxStale type={item.type} id={item.id} />;
  if (!teams) return loading;
  const team = teams.find((t) => t.id === item.id);
  if (!team || team.phase !== "awaiting_approval")
    return <InboxStale type={item.type} id={item.id} />;
  return (
    <section className="inbox-card">
      <ErrorMessage error={error} />
      <TeamProposalCard
        team={team}
        busy={busy}
        act={(operation) =>
          act(async () => {
            try {
              await operation();
            } finally {
              done();
            }
          })
        }
      />
    </section>
  );
}

/** The owner's memory review after a model switch, as in the agent's main chat. */
export function InboxMemoryReviewDetail({ item, done }) {
  const { reviews, error, loading: reading, reload } = useMemoryReviews();
  const review = reviews.find((r) => r.id === item.id);
  if (!review && (error || !reading)) return <InboxStale type={item.type} id={item.id} />;
  if (!review) return loading;
  return (
    <section className="inbox-card">
      <MemoryReviewCard
        key={`${review.id}:${review.revision}`}
        review={review}
        onApplied={async () => {
          await reload();
          done();
        }}
      />
    </section>
  );
}

/**
 * Agent work that stopped moving for a day (inbox-sources.js unresolved). It is
 * resolved where it lives, which "Open in context" opens; the item leaves once it is.
 */
export function InboxUnresolvedDetail({ item }) {
  return (
    <section className="inbox-card">
      <p>{copy.unresolved[item.kind] || copy.types.unresolved}</p>
      <p className="assistant-note">{copy.unresolved.blocks}</p>
    </section>
  );
}

/** A mod waiting for approval: decided on the Mods page, which "Open in context" shows. */
export function InboxModDetail({ item }) {
  return (
    <section className="inbox-card">
      <p>{item.kind === "mod-change" ? copy.mod.change : copy.mod.new}</p>
    </section>
  );
}

/**
 * A session waiting in its own terminal dialog (inbox-sources.js terminal waits), for
 * example an approval handed off to the terminal. It has no answer here: Open shows
 * the session's terminal, and the item leaves once the dialog is answered there.
 */
export function InboxTerminalDetail({ item, navigate }) {
  return (
    <section className="inbox-card inbox-terminal">
      <p>{copy.terminal.text}</p>
      <button
        type="button"
        className="button primary"
        onClick={() =>
          navigate({ view: "workspace", sessionId: item.source.id, mode: "terminal" })
        }
      >
        {copy.terminal.open}
      </button>
    </section>
  );
}
