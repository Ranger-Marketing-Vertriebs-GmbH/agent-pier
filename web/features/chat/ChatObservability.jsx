import React, { useState } from "react";
import StatusDot from "../../components/StatusDot.jsx";
import { activityTone } from "../../components/status-tones.js";
import { chatObservabilityCopy as copy } from "../../lib/i18n/messages/chat-observability.js";
import { sessionActivity } from "../sessions/sessionPresentation.js";
import { subagentHeading } from "./subagent-presentation.js";
import { liveActivity } from "./live-status.js";
import ContextBudget from "./ContextBudget.jsx";
import TokenDetails from "./TokenDetails.jsx";

export default function ChatObservability({
  session,
  liveStatus,
  observability,
  showSubagents,
  subagents = [],
  // The phone chat shows this line at the composer and adds its own entries.
  children,
}) {
  const [expanded, setExpanded] = useState(false);
  const activity = liveActivity(
    { ...sessionActivity(session), observedAt: session.activity?.observedAt },
    liveStatus,
    session.status === "running",
  );
  return (
    <div className={`chat-observability${expanded ? " expanded" : ""}`}>
      <span className="chat-activity" role="status" aria-label={copy.activity}>
        {activity.state === "working" ? (
          <span className="chat-working-spinner" aria-hidden="true" />
        ) : (
          <StatusDot
            tone={activity.limited ? "warning" : activityTone(activity.state)}
            className={`activity-dot ${activity.state}`}
          />
        )}
        {/* The spinner says Working; beside a detail the word only costs room. */}
        {activity.state === "working" && activity.detail ? (
          <span className="visually-hidden">{activity.label}</span>
        ) : (
          activity.label
        )}
        {activity.detail && (
          <span className="chat-activity-detail" title={activity.detail}>
            {activity.detail}
          </span>
        )}
      </span>
      <button
        type="button"
        className="chat-context-toggle"
        aria-expanded={expanded}
        aria-label={expanded ? copy.hideContext : copy.showContext}
        onClick={() => setExpanded((value) => !value)}
      >
        {copy.details} {expanded ? "⌃" : "⌄"}
      </button>
      <ContextBudget
        context={observability?.context || {}}
        stale={Boolean(observability?.stale)}
      />
      <TokenDetails totals={observability?.totals} limits={observability?.limits} />
      {subagents.length > 0 && (
        <button
          type="button"
          aria-label={copy.showSubagents}
          aria-haspopup="dialog"
          onClick={showSubagents}
        >
          {subagentHeading(subagents)}
        </button>
      )}
      {children}
    </div>
  );
}
