import { hiddenCharacterSource } from "../assistants/agent-ssh-text.js";
import { mailHtmlState } from "../assistants/mail/agent-mail-send-input.js";
import { cliName, codingCliIds } from "../clis/catalog.js";
import { ownerQuestions, questionKey } from "../craft/rebuild-questions.js";
import { serverMessages } from "../../lib/i18n/de.js";

// What waits for the owner, as uniform inbox items. Each item names where it comes
// from and links back there; answering always goes through that source's own
// endpoint, so an item carries no more than the source's own card shows.
export const inboxTypes = [
  "question",
  "approval",
  "gate",
  "craft",
  "mod",
  "action",
  "team",
  "memory-review",
  "unresolved",
  "terminal",
];
export const inboxTabs = ["questions", "approvals", "gates", "agents"];
const tabOf = {
  question: "questions",
  approval: "approvals",
  gate: "gates",
  // A rebuild's question or approval: answered on the rebuild, like a question.
  craft: "questions",
  // A mod's request to be installed or changed: the owner approves it on the Mods page.
  mod: "approvals",
  action: "agents",
  team: "agents",
  "memory-review": "agents",
  unresolved: "agents",
  // A wait in the CLI's own terminal: counted as the approval or question it is.
  terminal: "approvals",
};
// An item expiring within this window counts as "about to expire" and comes first.
export const expiringSoonMs = 15 * 60000;
const titleLimit = 200;

const text = (value) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, titleLimit) : "";
const iso = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const time = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
};
const folder = (cwd) =>
  typeof cwd === "string" ? cwd.split("/").filter(Boolean).at(-1) || "" : "";
const segment = (value) => encodeURIComponent(String(value));

function item(type, values) {
  return {
    type,
    tab: tabOf[type],
    ...values,
    title: text(values.title),
    createdAt: iso(values.createdAt) || new Date(0).toISOString(),
    expiresAt: iso(values.expiresAt),
  };
}

// The agent that started a session (session-creation.js startedBy), or null.
const agentOf = (session) =>
  session?.startedBy?.kind === "agent" && session.startedBy.assistantId
    ? { id: session.startedBy.assistantId, name: text(session.startedBy.name) }
    : null;

/**
 * A native CLI question or approval (request-broker.js listAll). `agent` names the
 * agent that started the session, `escalation` the agent that handed this prompt
 * to the owner, with its note.
 */
export function requestItem(entry, session, escalation = null) {
  const question = entry.kind === "question";
  const first = entry.questions?.[0];
  const subject = entry.subject || {};
  return item(question ? "question" : "approval", {
    id: entry.id,
    kind: entry.presentation || entry.kind,
    status: entry.status,
    revision: entry.revision,
    source: {
      kind: "session",
      id: entry.sessionId,
      name: session?.name || entry.sessionId,
      tool: entry.source,
    },
    // The question itself, or what the CLI wants to do; never a command line.
    title: question
      ? first?.header || first?.prompt
      : entry.presentation
        ? ""
        : subject.description || subject.tool || subject.name,
    agent: agentOf(session),
    escalation: escalation
      ? {
          agentId: escalation.agentId,
          agentName: text(escalation.agentName),
          note: typeof escalation.note === "string" ? escalation.note : null,
        }
      : null,
    createdAt: entry.createdAt,
    expiresAt: null,
    link: `/sessions/${segment(entry.sessionId)}/chat`,
  });
}

// An item's id is part of its address /inbox/<type>/<id>.
const addressable = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

/**
 * A session that waits in its own terminal dialog without an AgentPier request: an
 * approval handed off to the terminal (request-broker.js answer) or a dialog the CLI
 * reported but AgentPier never received. `kind` is what waits (`approval` or
 * `question`, inbox-sources.js terminalWait). Read only: the owner answers in the
 * terminal, which the item opens. Null for a session id that is no address.
 */
export function terminalWaitItem(session, activity, kind = "approval") {
  if (!addressable.test(session.id)) return null;
  return item("terminal", {
    id: session.id,
    kind,
    tab: kind === "question" ? "questions" : "approvals",
    status: "waiting",
    revision: null,
    source: {
      kind: "session",
      id: session.id,
      name: session.name || session.id,
      tool: session.tool,
    },
    title: "",
    agent: agentOf(session),
    createdAt: activity?.since,
    expiresAt: null,
    link: `/sessions/${segment(session.id)}/terminal`,
  });
}

/**
 * A question an agent asks in its chat while its turn waits (agent-questions.js
 * waitingAll), with the questions its card shows: the inbox answers it through the
 * chat's own route. Null for a request whose id is no address; it still waits in the
 * chat.
 */
export function agentQuestionItem(question, agents, conversations) {
  if (!addressable.test(question.id)) return null;
  const [first] = question.questions;
  return item("question", {
    id: question.id,
    kind: "agent-question",
    status: "pending",
    revision: null,
    source: {
      kind: "agent",
      id: question.assistantId,
      name: agents.get(question.assistantId)?.name || "",
    },
    conversationId: question.conversationId,
    title: first?.header || first?.text,
    questions: question.questions,
    createdAt: question.createdAt,
    expiresAt: question.expiresAt,
    link: chatLink(question.assistantId, question.conversationId, conversations),
  });
}

/** A pipeline run waiting at a gate or for a decision on a stage. */
export function gateItem(run) {
  const node = run.nodes?.find((n) => n.id === run.currentNodeId);
  const attempt = run.executionLog?.find((a) => a.id === run.currentAttemptId);
  return item("gate", {
    id: run.id,
    kind: node && !node.failReason ? "gate" : "decision",
    status: run.status,
    revision: run.revision,
    source: {
      kind: "pipeline",
      id: run.id,
      name: run.pipelineName || run.pipelineId || "",
      // The project's folder: the run's own worktree is named after its id.
      project: folder(run.cwd || run.workingDir),
    },
    title: node ? node.profileSnapshot?.name || node.label || node.kind || node.id : "",
    // What the run works on: the first line of its task.
    task: text(
      String(run.task || "")
        .trim()
        .split("\n", 1)[0],
    ),
    stage: node?.id || null,
    // A stage held at the token budget may not have started yet.
    createdAt:
      node?.budgetHold?.at || attempt?.finishedAt || node?.startedAt || run.createdAt,
    expiresAt: null,
    link: `/pipelines/runs/${segment(run.id)}`,
  });
}

/**
 * The open questions and approvals of a Craft Anything rebuild (craft-rebuilds.js
 * RebuildView), one item each at `<rebuildId>:<questionId>`. An approval's command
 * stays on its card; the list shows its title only.
 */
export function craftItems(rebuild) {
  return ownerQuestions(rebuild).map((question) =>
    item("craft", {
      id: questionKey(rebuild.id, question.id),
      kind: question.kind === "approval" ? "craft-approval" : "craft-question",
      // An approval counts under Approvals, a question under Questions.
      tab: question.kind === "approval" ? "approvals" : "questions",
      status: "pending",
      revision: null,
      // The rebuild's name is its project folder's.
      source: { kind: "craft", id: rebuild.id, name: text(rebuild.name) },
      title: question.title,
      createdAt: question.askedAt || rebuild.updatedAt || rebuild.createdAt,
      expiresAt: null,
      link: `/craft/${segment(rebuild.id)}`,
    }),
  );
}

/**
 * A mod waiting for the owner's approval (mod-service.js ModView with `pending`), at
 * `mod:<id>:<revision>`: a newer request for the same mod is a new item.
 */
export function modItem(mod) {
  const { pending } = mod;
  const name = text(pending.manifest?.name) || mod.id;
  return item("mod", {
    id: `mod:${mod.id}:${pending.revision}`,
    kind: mod.revision ? "mod-change" : "mod-new",
    status: "pending",
    // The pending request's revision. The inbox only links to the Mods page; the
    // approval there names the revision it showed (POST /api/mods/:id/approve).
    revision: pending.revision,
    source: { kind: "mod", id: mod.id, name },
    title: serverMessages.mods.inboxTitle(name),
    createdAt: pending.createdAt,
    expiresAt: null,
    // /mods/docs is the documentation; a mod that has that id from before is told apart.
    link: `/mods/${segment(mod.id)}${mod.id === "docs" ? "?mod=1" : ""}`,
  });
}

/** The chat an agent action is decided in: its own, or the agent's open one. */
export function chatLink(assistantId, conversationId, conversations) {
  const own =
    conversations.find(
      (c) => c.id === conversationId && c.assistantId === assistantId && !c.archivedAt,
    ) || conversations.find((c) => c.assistantId === assistantId && !c.archivedAt);
  return own
    ? `/agents/${segment(assistantId)}/chats/${segment(own.id)}`
    : `/agents/${segment(assistantId)}/settings`;
}

const hiddenAll = new RegExp(hiddenCharacterSource, "gu");
const visibleText = (value) =>
  String(value).replace(
    hiddenAll,
    (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}]`,
  );
const toolNames = Object.fromEntries(codingCliIds().map((id) => [id, cliName(id)]));
const actionTitle = (a) => {
  const p = a.payload || {};
  if (p.action === "coding_start") return p.task;
  if (p.action === "session_start") {
    const tool = p.options?.tool;
    return `${a.projectName || ""} · ${toolNames[tool] || tool || ""}`;
  }
  if (p.action === "memory_write") return p.title || p.content;
  if (p.action === "ssh" || p.action === "sftp") return p.hostName;
  if (p.action === "member_grant") return p.memberName;
  if (p.action === "hook_proposal") return p.name;
  if (p.action === "ssh_access") return p.name;
  // The account first; a hidden character in the subject shows as its code.
  if (p.action === "mail_send")
    return [p.accountName, visibleText(p.subject ?? "")].filter(Boolean).join(" · ");
  return "";
};

/**
 * What an email card carries besides its text: how many attachments, whether it
 * forwards a mail and which HTML version goes along (mailHtmlState).
 */
function mailFacts(p) {
  if (p?.action !== "mail_send") return {};
  return {
    mail: {
      attachments: Array.isArray(p.attachments) ? p.attachments.length : 0,
      forward: Boolean(p.forward),
      html: mailHtmlState(p),
    },
  };
}

/** An agent action awaiting approval: shell and SSH commands, coding, memory, grants. */
export function actionItem(action, agents, conversations) {
  const agent = agents.get(action.assistantId);
  return item("action", {
    id: action.id,
    kind: action.payload?.action || "action",
    status: action.state,
    revision: action.revision,
    source: { kind: "agent", id: action.assistantId, name: agent?.name || "" },
    ...(action.teamId ? { teamId: action.teamId } : {}),
    ...(action.memberName ? { memberName: text(action.memberName) } : {}),
    title: actionTitle(action),
    ...mailFacts(action.payload),
    createdAt: action.createdAt,
    expiresAt: action.expiresAt,
    link: chatLink(action.assistantId, action.conversationId, conversations),
  });
}

/** A lead agent's team proposal waiting for the owner. */
export function teamItem(team, agents, conversations) {
  const lead = agents.get(team.parentAssistantId);
  return item("team", {
    id: team.id,
    kind: "proposal",
    status: team.phase,
    revision: team.revision,
    source: { kind: "agent", id: team.parentAssistantId, name: lead?.name || "" },
    title: team.objective,
    members: Array.isArray(team.members) ? team.members.length : 0,
    createdAt: team.createdAt,
    expiresAt: null,
    link: chatLink(team.parentAssistantId, team.parentConversationId, conversations),
  });
}

/**
 * The owner's card after a model switch's memory review (memory-reviews.js): how many
 * entries it names, never their text; the switch's models are its title.
 */
export function memoryReviewItem(review, conversations) {
  return item("memory-review", {
    id: review.id,
    kind: "memory-review",
    status: "awaiting_approval",
    revision: review.revision,
    source: { kind: "agent", id: review.assistantId, name: review.assistantName || "" },
    title: review.switch ? `${review.switch.from} → ${review.switch.to}` : "",
    agents: review.agents.length,
    entries: review.agents.reduce((sum, a) => sum + a.entries.length, 0),
    createdAt: review.createdAt,
    expiresAt: null,
    link: chatLink(review.assistantId, review.conversationId, conversations),
  });
}

/**
 * Agent work that stopped moving and waits for the owner to resolve it where `link`
 * points (inbox-sources.js unresolved): a Telegram input still open, a chat turn
 * whose outcome is unknown, an agent action without progress. Like the others it
 * leaves once resolved there; `kind` names which, `status` its state.
 */
export function unresolvedItem({ kind, id, state, agent, since, link }) {
  return item("unresolved", {
    id: `${kind}-${id}`,
    kind,
    status: state,
    revision: null,
    source: { kind: "agent", id: agent?.id ?? "", name: agent?.name ?? "" },
    title: "",
    createdAt: since,
    expiresAt: null,
    link,
  });
}

/** About to expire first (soonest first), then the longest waiting. */
export function sortItems(items, now = Date.now()) {
  const soon = (i) =>
    i.expiresAt !== null && Date.parse(i.expiresAt) - now <= expiringSoonMs;
  return [...items].sort((a, b) => {
    const sa = soon(a),
      sb = soon(b);
    if (sa !== sb) return sa ? -1 : 1;
    const order = sa
      ? Date.parse(a.expiresAt) - Date.parse(b.expiresAt)
      : Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return order || `${a.type}:${a.id}`.localeCompare(`${b.type}:${b.id}`);
  });
}

export function countItems(items) {
  const counts = { all: items.length };
  for (const tab of inboxTabs) counts[tab] = 0;
  for (const i of items) counts[i.tab]++;
  return counts;
}

/** Changes whenever an item comes, goes or changes its state. */
export function itemsSignature(items) {
  return items
    .map(
      (i) =>
        `${i.type}:${i.id}:${i.kind ?? ""}:${i.status ?? ""}:${i.revision ?? ""}${i.escalation ? ":escalated" : ""}`,
    )
    .sort()
    .join("|");
}
