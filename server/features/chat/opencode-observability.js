import {
  list,
  object,
  text,
  timestamp,
  emptyContext,
  inputTokens,
  contextValue,
  agentStatus,
  putAgent,
} from "./observability-values.js";
import { openCodeTotals, usageFromTotals } from "./token-usage.js";

// `task` is the tool's name in a session that OpenCode 1 recorded.
const SUBAGENT_TOOLS = ["subagent", "task"];
const OUTCOMES = {
  succeeded: "completed",
  completed: "completed",
  interrupted: "stopped",
  cancelled: "stopped",
  failed: "failed",
};

/** The status a subagent tool call shows; a background one ends in a later message. */
function callStatus(state, metadata) {
  if (state.status === "error")
    return object(state.error).type === "aborted" ? "stopped" : "failed";
  if (state.status !== "completed")
    return state.status === "streaming" ? "running" : agentStatus(state.status);
  return metadata.status === "running" ? "unknown" : "completed";
}

/** Usage of every subagent session the server listed. */
function childUsage(children, more) {
  if (!children?.length) return null;
  const agents = {};
  let unavailable = more ? 1 : 0;
  for (const child of children) {
    const usage = usageFromTotals(openCodeTotals(child));
    if (usage) agents[child.id] = usage;
    else unavailable++;
  }
  return { agents, toolUses: {}, workflow: null, unavailable, observedAt: null };
}

/**
 * What `{ info, messages }` of a session shows. With `children` (its subagents'
 * sessions, `moreChildren` when the list was cut) and `active` (the ids of the sessions
 * that run now), both from the running server, a subagent's status is the current one.
 */
export function observeOpenCode(content) {
  const { info, children, moreChildren, active } = object(content);
  let context = emptyContext();
  const agents = new Map();
  for (const message of list(content?.messages)) {
    const at = timestamp(message?.time?.completed ?? message?.time?.created);
    if (message?.type === "compaction" && message.status === "completed")
      context = {
        ...context,
        usedTokens: null,
        remainingPercent: null,
        source: null,
        observedAt: at,
      };
    if (message?.type === "synthetic") {
      const { source, childID, agent, state } = object(message.metadata);
      if (source === "subagent")
        putAgent(agents, childID, {
          ...(!agents.has(childID) && {
            name: text(agent),
            task: text(message.description),
            source: "opencode-subagent",
          }),
          status: OUTCOMES[state] ?? "failed",
          updatedAt: at,
        });
    }
    if (message?.type !== "assistant") continue;
    const usage = object(message.tokens),
      used = inputTokens(usage.input, usage.cache?.read, usage.cache?.write);
    if (
      !message.error &&
      (message.time?.completed !== undefined || used > 0) &&
      Object.hasOwn(usage, "input")
    ) {
      const { providerID, id } = object(message.model);
      const modelId = text(providerID) && text(id) ? `${providerID}/${id}` : null;
      context = contextValue(used, { modelId, observedAt: at });
    }
    for (const part of list(message.content)) {
      if (part?.type !== "tool" || !SUBAGENT_TOOLS.includes(part.name)) continue;
      const state = object(part.state),
        metadata = object(state.metadata),
        input = object(state.input);
      putAgent(agents, metadata.sessionID ?? metadata.sessionId, {
        name: text(input.agent ?? input.subagent_type),
        task: text(input.description),
        status: callStatus(state, metadata),
        source: "opencode-subagent",
        updatedAt: timestamp(part.time?.completed ?? part.time?.created) ?? at,
        // Each call is one run; a call that names a child's session continues it.
        runStartedAt: timestamp(part.time?.created),
      });
    }
  }
  for (const child of list(children)) {
    const running = active?.has(child.id) === true;
    // One that runs on from an older page counts too; ended ones stay there.
    if (!running && !agents.has(child.id)) continue;
    const status = running ? "running" : OUTCOMES[child.outcome];
    putAgent(agents, child.id, {
      ...(!agents.has(child.id) && {
        name: text(child.agent),
        task: text(child.title),
        source: "opencode-subagent",
        updatedAt: child.time?.updated,
        runStartedAt: child.time?.busy ?? child.time?.created,
      }),
      ...(status && { status }),
    });
  }
  return {
    context,
    subagents: [...agents.values()],
    stale: false,
    totals: openCodeTotals(info),
    subagentUsage: childUsage(children, moreChildren),
  };
}
