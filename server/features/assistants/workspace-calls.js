import { approvalRevision, exact } from "./assistant-access.js";
import { notifyAction } from "./assistant-action-notifications.js";
import { assistantProblem, textValue } from "./assistant-validation.js";
import { memberActions, memberContext, ownerTelegram } from "./team-coding.js";
import { fileActions } from "./agent-project-files.js";
import { withExcerpts } from "../memory/memory-search.js";
import { taskWritable } from "./lead-request-store.js";
import { workflowDefinitions } from "./team-plugin/workflow-tools.js";
import { resultTurn } from "./member-result-writes.js";
import { isUserAgent, memberLevel } from "../users/user-access.js";
import { directTurn } from "./memory-write-policy.js";
import { userAgentLocked } from "../users/user-agent-lock.js";
import { ownerTurn } from "./owner-runs.js";
import { liveAttempt } from "./run-confirmation.js";
import {
  hookActionAllowed,
  hookContext,
  recordHookCoding,
} from "./agent-hook-workspace.js";

const workspaceKeys = Object.keys(workflowDefinitions.workspace.parameters.properties);
// What a task from the member's lead reaches: the member's own folders and coding
// projects and what the lead shares with it (lead-shares.js), never project memory.
const leadTaskActions = new Set([
  "catalog",
  "actions",
  "coding_start",
  "coding_status",
  "coding_artifacts",
]);
// What a routine run reaches: what an owner turn does, apart from cancelling a run.
const routineRefused = new Set(["coding_cancel"]);

// AgentPier's browser note in a restricted user's chat (browser-hand-back.js): her
// agent goes on with the browser task on her folders while she still uses it.
const userBrowserNote = (origin, agent, chat) =>
  origin?.kind === "browser-hand-back" &&
  typeof origin.userId === "string" &&
  origin.userId === chat.userId &&
  !!memberLevel(agent, origin.userId);

/**
 * The turn context of a workspace call: any turn of the owner's own chat with their
 * agent that is not someone else's content (owner-runs.js: their messages, also from
 * Telegram, check-ins, reminders), a run of that chat without a turn (`ownerRun`),
 * a restricted user's own turn on their agent (also AgentPier's browser note in
 * her chat, `userBrowserNote`), a temporary member's team turn
 * (team-coding.js), a task the member's lead delegated to it (leadRequestContext), a
 * lead's follow-up on its member's result (`memberResult`: the lead's own folders and
 * projects, never shares) or a hook run (`hook`, agent-hook-workspace.js). Every
 * other turn is refused.
 */
export function workspaceContext(w, inv, { codingStart = false } = {}) {
  inv.assertCurrent();
  if (!inv.attemptId && inv.hook) return hookContext(w, inv);
  if (!inv.attemptId && inv.routine) return routineContext(w, inv);
  if (!inv.attemptId && inv.ownerRun) return ownerRunContext(w, inv);
  // The call waited for the admission lock, which a send holds until it is
  // acknowledged or times out: its own run proves a send that timed out meanwhile.
  const attempt = liveAttempt(w.a, inv);
  const req = w.a.ledger.getRequest(attempt.requestId),
    chat = w.a.store.getConversation(req.conversationId);
  const origin = w.a.teams.store.context(req.id);
  if (origin.kind === "team-member") return memberContext(w, chat, attempt, origin);
  if (origin.kind === "lead-request")
    return leadRequestContext(w, chat, attempt, req, origin);
  if (origin.kind === "coding-start") {
    const action = w.store.get(origin.actionId);
    if (
      !codingStart ||
      action.payload.action !== "coding_start" ||
      !action.codingStartPending ||
      (action.memberConversationId || action.conversationId) !== chat.id ||
      req.clientRequestId !== `coding-start:${action.id}`
    )
      throw assistantProblem("invalid", 403);
    w.access.eligible(chat.assistantId);
    return {
      assistantId: action.assistantId,
      conversationId: chat.id,
      attemptId: attempt.id,
      origin,
      codingStart: action.id,
      ...(action.requestedBy ? { requestedBy: action.requestedBy } : {}),
    };
  }
  const agent = w.access.eligible(chat.assistantId);
  // A lead's follow-up on its member's result acts like the lead's own work
  // (member-result-writes.js), on the lead's own access only.
  const memberResult =
    origin.kind === "member-result"
      ? resultTurn(w.a, origin.requestId, attempt.id)
      : null;
  // A restricted user's own turn counts only on an agent they are a user of, and so
  // does AgentPier's browser note in her chat; a member's result only as that proven
  // follow-up.
  if (
    !memberResult &&
    !directTurn(origin, agent) &&
    !userBrowserNote(origin, agent, chat) &&
    (origin.kind === "member-result" || !ownerTurn(agent, chat, origin))
  )
    throw assistantProblem("invalid", 403);
  return {
    assistantId: chat.assistantId,
    conversationId: chat.id,
    attemptId: attempt.id,
    origin,
    ...(memberResult ? { memberResult: { requestId: memberResult.id } } : {}),
  };
}

/**
 * A run of the owner's chat without a turn (TeamBridge.prepare, re-checked on every
 * step by owner-runs.js): OpenClaw's follow-up after a background command, a
 * heartbeat. It works like the owner's turn, on the agent's standing grants.
 */
function ownerRunContext(w, inv) {
  const chat = w.a.store.getConversation(inv.ownerRun.conversationId);
  w.access.eligible(chat.assistantId);
  return {
    assistantId: chat.assistantId,
    conversationId: chat.id,
    attemptId: null,
    origin: { kind: "agent-run" },
    ownerRun: { key: `run:${inv.sessionKey}:${inv.runId || ""}` },
  };
}

/**
 * A routine's own run (TeamBridge.routineRun: a bound, enabled routine of a
 * personal agent with routines on, re-checked on every step): the agent's own
 * project folders and its lead's standing shares at their levels, read-only only
 * when the owner switched "May write" off for the routine (`routineWrites: false` on
 * its binding, read live here).
 */
function routineContext(w, inv) {
  const agent = w.access.eligible(inv.routine.conversation.assistantId);
  const run = w.a.routines?.runOrigin(agent, inv.sessionKey);
  if (!run || run.binding.id !== inv.routine.binding.id)
    throw assistantProblem("invalid", 403);
  const { binding, conversation } = run;
  return {
    assistantId: agent.id,
    conversationId: conversation.id,
    attemptId: null,
    origin: { kind: "routine", bindingId: binding.id },
    routine: {
      bindingId: binding.id,
      name: binding.definition?.name || "",
      // The owner's "May write", or for a lead's routine its autonomous usage.
      writable: w.a.routines?.writable?.(binding) ?? binding.routineWrites !== false,
      key: `routine:${inv.sessionKey}`,
      sessionKey: inv.sessionKey,
    },
  };
}

/**
 * A permanent member's turn for a task of its lead, while that task runs in exactly
 * this turn: `leadRequest` carries the task and whether it may change files
 * (taskWritable: the owner's request, an autonomous lead or a routine the owner
 * marked "May write").
 */
function leadRequestContext(w, chat, attempt, req, origin) {
  const r = w.a.teams?.store?.find(origin.requestId);
  if (
    !r ||
    r.kind !== "lead-request" ||
    r.memberAssistantId !== chat.assistantId ||
    req.clientRequestId !== `lead-request:${r.id}` ||
    !["dispatching", "running", "uncertain"].includes(r.phase) ||
    r.cancelRequested
  )
    throw assistantProblem("invalid", 403);
  const lead = w.a.store.getAssistant(r.parentAssistantId);
  if (lead.archivedAt) throw assistantProblem("invalid", 403);
  w.access.eligible(chat.assistantId);
  const telegram = ownerTelegram(r.origin);
  return {
    assistantId: chat.assistantId,
    conversationId: chat.id,
    attemptId: attempt.id,
    origin,
    leadRequest: {
      id: r.id,
      leadId: r.parentAssistantId,
      writable: taskWritable(r),
      // A sibling's request: never a share for a task. One the lead started (its
      // request, assignment or routine; peerLeadScope) reaches only the lead's
      // standing shares, as the lead's own would, for reads and writes.
      ...(r.fromMemberId
        ? {
            peer: true,
            sharesOnly: r.leadScope === true || r.peerWrites?.kind === "lead-task",
          }
        : {}),
    },
    ...(telegram ? { telegram } : {}),
  };
}

// A sibling's request the lead started uses only the lead's standing shares; a lead
// task's own share counts in that task alone.
const sharesOnly = (ctx) => !!ctx.leadRequest?.peer && !!ctx.leadRequest.sharesOnly;
const shareScope = (ctx) => ({
  requestId: ctx.leadRequest && !ctx.leadRequest.peer ? ctx.leadRequest.id : null,
});

/**
 * The project a call works on, under the agent's own grant or, failing that, a
 * share of its lead (lead-shares.js; in a lead's task also that task's own):
 * `{ policy, inherited }`. A sibling's request the lead started uses only the
 * lead's standing shares.
 */
function authorizeCall(w, ctx, projectId, pipelineId) {
  const scope = shareScope(ctx);
  const viaShare = () => {
    const share = w.shares.coding(ctx.assistantId, projectId, scope);
    if (!share) throw assistantProblem("invalid", 403);
    const inherited = {
      leadId: share.leadId,
      requestId: share.requestId || null,
      shareId: share.shareId,
    };
    return {
      policy: w.shares.authorize(
        ctx.assistantId,
        projectId,
        pipelineId,
        undefined,
        inherited,
      ),
      inherited,
    };
  };
  if (sharesOnly(ctx)) return viaShare();
  try {
    return { policy: w.access.authorize(ctx.assistantId, projectId, pipelineId) };
  } catch (error) {
    // A follow-up on a member's result uses the lead's own grants only.
    if (ctx.requestedBy || ctx.memberResult || error.status !== 403) throw error;
    try {
      return viaShare();
    } catch {
      throw error;
    }
  }
}

/** The catalog: own projects and pipelines, and what the lead shares (`sharedBy`). */
function catalog(w, ctx) {
  const scope = shareScope(ctx);
  // A hook run without Coding sees only its folders: no projects, pipelines or shares.
  const noCoding = !!ctx.hook && !ctx.hook.coding;
  const own =
    sharesOnly(ctx) || noCoding
      ? { projectIds: [], pipelineIds: [], projectFiles: {} }
      : w.access.get(ctx.assistantId);
  const shared = noCoding ? [] : w.shares.codingProjects(ctx.assistantId, scope);
  // A routine without "May write" sees its folders as read-only (visible).
  const levels = w.folders.visible(ctx);
  const all = w.access.catalog();
  const folders = new Map(w.folders.describe(levels).map((f) => [f.projectId, f]));
  const leads = new Map(shared.map((s) => [s.projectId, s.leadId]));
  const pipelineIds = new Set(own.pipelineIds);
  for (const leadId of new Set(leads.values()))
    for (const id of w.access.get(leadId).pipelineIds) pipelineIds.add(id);
  const ids = new Set([...own.projectIds, ...leads.keys(), ...folders.keys()]);
  return {
    // A granted folder names its path and level (agent-project-files.js).
    projects: all.projects
      .filter((x) => ids.has(x.id))
      .map(({ id, name }) => {
        const folder = folders.get(id);
        return {
          id,
          name,
          ...(folder ? { folder: { path: folder.path, access: folder.access } } : {}),
          ...(!own.projectIds.includes(id) && leads.has(id)
            ? { sharedBy: leads.get(id) }
            : {}),
        };
      }),
    pipelines: all.pipelines.filter((x) => pipelineIds.has(x.id)),
  };
}

/** One agentpier_workspace call (AssistantWorkflows.invoke, under admission). */
export async function workspaceCall(w, inv, input) {
  const ctx = workspaceContext(w, inv, { codingStart: true });
  exact(input, workspaceKeys);
  if (
    ctx.codingStart &&
    (!["coding_status", "coding_artifacts"].includes(input.action) ||
      input.id !== ctx.codingStart)
  )
    throw assistantProblem("invalid", 403);
  // A hook run reaches what its ticks allow, nothing else (agent-hook-workspace.js).
  if (ctx.hook && !hookActionAllowed(ctx, input.action))
    throw assistantProblem("invalid", 403);
  // Project folders are the member's own grant (agent-project-files.js).
  if (fileActions.has(input.action)) return w.folders.invoke(ctx, input);
  // A file for the agent's own browser, from the same folders or its workspace
  // (agent-browser-uploads.js).
  if (input.action === "browser_upload_stage") return w.browserUploads.stage(ctx, input);
  // A user agent reaches only its folders: no coding, no project memory.
  if (input.action !== "catalog" && isUserAgent(w.a.store.getAssistant(ctx.assistantId)))
    throw userAgentLocked();
  if (ctx.requestedBy && !ctx.codingStart && !memberActions.has(input.action))
    throw assistantProblem("invalid", 403);
  if (ctx.leadRequest && !leadTaskActions.has(input.action))
    throw assistantProblem("invalid", 403);
  if (ctx.routine && routineRefused.has(input.action))
    throw assistantProblem("invalid", 403);
  if (input.action === "catalog") return catalog(w, ctx);
  if (["coding_status", "coding_cancel", "coding_artifacts"].includes(input.action))
    return w.coding.call(
      ctx.assistantId,
      input.id,
      {
        coding_status: "run_get",
        coding_cancel: "run_cancel",
        coding_artifacts: "run_artifacts",
      }[input.action],
      input.nodeId ? { nodeId: input.nodeId } : {},
      ctx.requestedBy,
    );
  if (input.action === "actions") return w.list(ctx.assistantId);
  const { policy: p, inherited } = authorizeCall(
    w,
    ctx,
    input.projectId,
    input.pipelineId,
  );
  if (input.action === "memory_search") {
    return withExcerpts(
      w.s.memory.list(input.projectId, {
        query: input.query || "",
        page: input.page || 1,
      }),
    );
  }
  if (input.action === "memory_read") return w.s.memory.read(input.projectId, input.id);
  if (!["memory_write", "coding_start"].includes(input.action))
    throw assistantProblem("invalid");
  const payload =
    input.action === "coding_start"
      ? {
          action: input.action,
          projectId: input.projectId,
          pipelineId: textValue(input.pipelineId, 100),
          task: textValue(input.task, 65536),
          ...(input.baseBranch ? { baseBranch: textValue(input.baseBranch, 300) } : {}),
        }
      : {
          action: input.action,
          projectId: input.projectId,
          title: textValue(input.title, 200),
          content: textValue(input.content, 32768),
          ...(input.id ? { id: input.id, expectedRevision: input.expectedRevision } : {}),
        };
  // A lead's share covers coding requests, never the project's memory.
  if (input.action === "memory_write" && (!p.memoryWrite || inherited))
    throw assistantProblem("invalid", 403);
  if (
    payload.id &&
    (!Number.isSafeInteger(payload.expectedRevision) || payload.expectedRevision < 1)
  )
    throw assistantProblem("invalid");
  inv.assertCurrent();
  const { leadRequest: task, routine, hook, memberResult, ownerRun, ...stored } = ctx;
  const action = w.store.reserve({
    ...stored,
    payload,
    accessRevision: approvalRevision(p),
    key: `${hook?.key || routine?.key || ownerRun?.key || inv.attemptId}:${inv.toolCallId}`,
    // A member's request, every request on a lead's share and every request in a
    // lead's or sibling's task waits for the owner, whatever the standing permission
    // says. A routine's run and a lead's follow-up on its member's result follow the
    // project's "start without approval" like the owner's turn (AGENTPIER-276). A
    // hook's Coding tick starts its request on the agent's own project.
    state:
      input.action === "coding_start" &&
      !inherited &&
      (hook ? hook.coding : p.autonomous && !ctx.requestedBy && !task)
        ? "approved"
        : "awaiting_approval",
    ...(inherited ? { inherited } : {}),
    ...(routine ? { routineId: routine.bindingId } : {}),
    ...(hook ? { hookId: hook.hookId, hookEventId: hook.eventId } : {}),
    // Requested in a follow-up on a member's result.
    ...(memberResult ? { via: "member-result", resultOf: memberResult.requestId } : {}),
    // A task's request waits in the lead's chat too (assistant-action-store.js delegated).
    ...(task
      ? {
          leadRequestId: task.id,
          leadAssistantId: task.leadId,
          memberName: w.a.store.getAssistant(ctx.assistantId).name,
        }
      : {}),
    projectName: w.s.memory.project(input.projectId).name,
    ...(input.pipelineId
      ? { pipelineName: w.s.pipelineDefinitions.getPipeline(input.pipelineId).name }
      : {}),
  });
  if (hook && input.action === "coding_start") recordHookCoding(w, ctx, action);
  if (action.state === "awaiting_approval") notifyAction(w, action, "approval");
  w.a.changed();
  return w.project(action);
}
