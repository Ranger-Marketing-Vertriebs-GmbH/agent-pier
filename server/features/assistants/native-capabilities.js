import { isUserAgent } from "../users/user-access.js";
import { goalAgent, mayCreateProjects, mayOpenPreviews } from "./goal-turns.js";

export const capabilityKeys = [
  "memory",
  "reminders",
  "webSearch",
  "webFetch",
  "browser",
  "documents",
  "readPdfs",
  "createImages",
];
export const capabilityTools = {
  webSearch: ["web_search"],
  webFetch: ["web_fetch"],
  browser: ["browser"],
  documents: ["view_image"],
  // OpenClaw reads a PDF with the global agents.defaults.pdfModel (an agent entry
  // cannot name its own); the tool guard names each call's model (pdf-policy.js).
  readPdfs: ["pdf"],
  // OpenClaw's image_generate through the ChatGPT account (gpt-image-2); its results
  // reach the owner as shared files (generated-images.js).
  createImages: ["image_generate"],
};
export const webCapabilityKeys = [
  "webSearch",
  "webFetch",
  "browser",
  "documents",
  "readPdfs",
  "createImages",
];
export const memoryTools = ["memory_search", "memory_get", "read", "write", "edit"];
// Writes reach the workspace only through the plugin's before_tool_call guard, which
// is verified live on these runtimes; elsewhere memory stays read-only.
export const guardedTools = ["write", "edit"];
// Tools offered only while the plugin's tool guard is proven: the guarded writes, the
// browser, whose calls the guard pins to the agent's own profile, image creation,
// whose calls it checks and audits (image-policy.js), and PDF reading, whose calls it
// keeps on workspace files and the model AgentPier names (tool-guard.js pdfCall).
export const guardGatedTools = [...guardedTools, "browser", "image_generate", "pdf"];
const guardGatedCapabilities = ["browser", "createImages", "readPdfs"];
export const writeGuardRuntimes = ["2026.11.13", "2026.12.18"];
export const delegationTools = [
  "agentpier_team_propose",
  "agentpier_team_status",
  "agentpier_team_stop",
  "agentpier_team_members",
  "agentpier_team_ask",
  "agentpier_team_delegate",
  "agentpier_team_cancel",
  "agentpier_team_groups",
  "agentpier_team_group_delegate",
  "agentpier_team_archive",
  "agentpier_team_grant",
  "agentpier_team_member_update",
  "agentpier_team_member_summarise",
  "agentpier_team_models",
  "agentpier_team_member_routine",
  "agentpier_team_promote",
  "agentpier_team_templates",
];
// What a routine's run of a lead reaches of its team: questions, read-only tasks and
// the member list. The bridge binds them to the routine (TeamBridge.routineRun).
export const routineTeamTools = [
  "agentpier_team_members",
  "agentpier_team_ask",
  "agentpier_team_delegate",
];
// A team member's own tools: its siblings of the same lead (questions and tasks) and
// reports to its lead. Only members hold them; a lead keeps delegationTools.
export const memberTeamTools = [
  "agentpier_team_peers",
  "agentpier_team_peer_ask",
  "agentpier_team_peer_delegate",
  "agentpier_team_report",
];
// Ordered from least to most trusted. "review" (OpenClaw's exec mode "auto") lets a
// model review each command that is not always allowed: it runs routine ones, refuses
// some and hands the rest to the owner (docs/assistant-shell-qualification.md (i)).
// A runtime offers a level only when its trait `approvals.shellLevels` names it.
export const shellLevels = ["off", "approval", "review", "full"];
// The levels on which a command may wait for the owner's decision.
export const askingShellLevels = ["approval", "review"];
export const shellTools = ["exec", "process"];
// OpenClaw's session tools that only read: they list, read and search the agent's
// own earlier chats, never another agent's (`tools.sessions.visibility: "agent"`,
// runtime-config.js). Part of memory: an agent holds them while its memory is on
// (toolGrants), never an agent of users or one with its own bot for other people,
// whose sessions are other people's chats, and never a temporary team member.
// `sessions_send`, `sessions_spawn` and OpenClaw's other session tools, which run,
// steer or change a session, are granted to no agent.
export const recallTools = ["sessions_list", "sessions_history", "sessions_search"];
// OpenClaw's session tools: they read (and can steer) other sessions of the agent,
// so an agent with its own bot for other people never gets them.
export const sessionTools = [
  "session_status",
  "sessions_list",
  "sessions_history",
  "sessions_search",
  "sessions_send",
  "sessions_spawn",
];
// OpenClaw's ask_user: a question to the owner in the agent's chat, which waits for
// the answer (agent-questions.js). Held by an owner's own agents only, as nobody else
// could answer: a team member reports to its lead, a restricted user's chat shows no
// question card (lockedTools), and a bot's other people must never be asked as the
// owner (senderLockedTools). Routines and hook runs leave it out (routineTools,
// agent-hook-rights.js hookTools): nobody is there to answer.
export const questionTools = ["ask_user"];
// What an agent with its own Telegram bot for other people never holds: the session
// tools, questions to the owner (questionTools), email (its grants are refused too,
// mail/agent-mail-grants.js), project creation and rebuilds (goal-turns.js
// mayCreateProjects), previews (mayOpenPreviews) and Android devices
// (agent-device-origin.js deviceAgent).
export const senderLockedTools = [
  ...sessionTools,
  ...questionTools,
  "agentpier_mail",
  "agentpier_project",
  "agentpier_preview",
  "agentpier_craft",
  "agentpier_device",
];
/**
 * What an agent of restricted users never holds, whatever its stored settings say:
 * shell, SSH, team tools, the session tools that read its other users' chats and
 * questions to the owner, which its users' chats cannot answer
 * (users/user-agent-lock.js). Its compiled entry also denies them explicitly.
 */
export const lockedTools = [
  ...shellTools,
  ...questionTools,
  "agentpier_ssh",
  "agentpier_goal",
  "agentpier_hook",
  "agentpier_ssh_access",
  "agentpier_coding_session",
  "agentpier_mail",
  "agentpier_project",
  "agentpier_preview",
  "agentpier_craft",
  "agentpier_device",
  ...delegationTools,
  ...memberTeamTools,
  ...sessionTools,
];
/**
 * The run-level cap of a routine (payload.toolsAllow): every tool an agent's own
 * profile can hold, so OpenClaw's intersection with the agent's tools.allow leaves
 * exactly the agent's current chat tools and a capability change needs no job
 * rewrite. Writes stay with the tool guard, which admits a routine's own run
 * (TeamBridge.routineWrite). recallTools are in: a routine's run is a session of the
 * same agent, so it reads that agent's chats only, and an agent whose chats are other
 * people's never holds them. Left out: reminders and routines (a routine never
 * schedules), questions to the owner (questionTools: nobody is there to answer) and
 * every other team tool (the bridge serves them only in an owner's
 * chat turn). `agentpier_workspace` is in for project folders and coding requests
 * (workspace-calls.js routineContext): folders keep the agent's levels unless the
 * owner switched "May write" off for the routine. `agentpier_ssh` is in: the bridge
 * admits a routine's run session for SSH only on hosts marked "Trusted", for
 * `agentpier_share_file` into the routine's chat and Telegram, and for a lead's
 * routineTeamTools with the routine as origin: its tasks write while the routine's
 * "May write" is on. A member's routine also reaches memberTeamTools;
 * OpenClaw's intersection with the agent's tools.allow keeps them from leads. `*__*`
 * stands for the agent's MCP tools (`<server>__<tool>`).
 */
export const routineTools = [
  "session_status",
  ...memoryTools,
  ...recallTools,
  ...Object.values(capabilityTools).flat(),
  ...shellTools,
  "agentpier_ssh",
  "agentpier_share_file",
  "agentpier_pinboard",
  "agentpier_card",
  // Project folders at the agent's levels, read-only once "May write" is off.
  "agentpier_workspace",
  // Coding sessions on projects with sessions on (coding-sessions/session-turns.js).
  "agentpier_coding_session",
  // Email on the agent's grants; a send without a matching rule waits for the owner.
  "agentpier_mail",
  // The agent's Android devices; a routine never creates, resets or deletes one.
  "agentpier_device",
  ...routineTeamTools,
  ...memberTeamTools,
  "*__*",
];
export const personalEligible = (assistant) =>
  !assistant.archivedAt &&
  (!assistant.teamMemberId || assistant.lifetime === "permanent");
/**
 * A temporary member that runs with what its lead granted it, within what the lead
 * holds right now. The store resolves `inherited` on every read (memberInheritance
 * in member-grants.js) and never stores it, so a change to the lead reaches the
 * member's next apply without copying anything.
 */
export const inheritsFromLead = (assistant) =>
  !!assistant.teamMemberId &&
  assistant.lifetime !== "permanent" &&
  !assistant.archivedAt &&
  !!assistant.inherited;
/**
 * Whether an agent has native memory: its own setting, or for a temporary member
 * always (its own writable memory; the lead's memory grant only adds the read-only
 * copy of the lead's, member-memory.js).
 */
export const memoryEnabled = (assistant) =>
  personalCapabilities(assistant).memory || inheritsFromLead(assistant);
/**
 * Whether an agent may look up its own earlier chats (recallTools): its memory is on
 * and its sessions are the owner's. Never an agent of users (lockedTools), never a
 * temporary member (its memory is always on, but its work ends with its team). An
 * agent with its own bot for other people loses them with senderLockedTools.
 */
export const recallsChats = (assistant) =>
  !isUserAgent(assistant) &&
  !inheritsFromLead(assistant) &&
  personalCapabilities(assistant).memory;
/**
 * Whether a call of `toolName` by `assistant` (or no known agent) is a read of
 * earlier chats it may not make, whatever its compiled entry says: the tool guard
 * asks for every call (team-bridge.js toolPolicy). `senderFacing(assistant)`: the
 * running Gateway serves its own bot for other people.
 */
export const recallRefused = (assistant, toolName, senderFacing) =>
  recallTools.includes(toolName) &&
  !(assistant && recallsChats(assistant) && !senderFacing?.(assistant));
/** Whether the agent's browser shows a window; a user agent's never does (hard lock). */
export const browserVisible = (assistant) =>
  !isUserAgent(assistant) && assistant?.browserVisible === true;
/** The effective shell level; ineligible or unset profiles and user agents have none. */
export function personalShell(assistant) {
  if (isUserAgent(assistant)) return "off";
  if (inheritsFromLead(assistant))
    return shellLevels.includes(assistant.inherited.shell)
      ? assistant.inherited.shell
      : "off";
  return personalEligible(assistant) && shellLevels.includes(assistant.shell)
    ? assistant.shell
    : "off";
}
const names = (list) =>
  Array.isArray(list)
    ? [...new Set(list.filter((name) => typeof name === "string"))].sort()
    : [];
/**
 * The agent's own skill list (agent-skills.js): what the owner switched on for it,
 * sorted, without duplicates; a temporary member's is its lead's grant, an archived
 * agent has none. Owner edits, the catalog's switches and its "N agents" count read
 * this one, so a skill a lead shares is never stored as the member's own.
 */
export function ownSkills(assistant) {
  const source = inheritsFromLead(assistant)
    ? assistant.inherited
    : personalEligible(assistant) && assistant;
  return source ? names(source.skills) : [];
}
/**
 * The skills a permanent member holds through its lead right now (`leadSkills`,
 * resolved on every read, lead-capability-shares.js), never its own setting. None for
 * an agent of users: only the owner's own switch widens what such an agent reads.
 */
export const leadSharedSkills = (assistant) =>
  personalEligible(assistant) && !inheritsFromLead(assistant) && !isUserAgent(assistant)
    ? names(assistant.leadSkills)
    : [];
/**
 * The skills compiled for an agent: its own list (ownSkills) and, for a permanent
 * member, what its lead shares with it now. Every compile check (shadowed, damaged,
 * needs settings, not reported) applies to a shared name as to an own one.
 */
export function personalSkills(assistant) {
  const own = ownSkills(assistant);
  const shared = leadSharedSkills(assistant);
  return shared.length ? [...new Set([...own, ...shared])].sort() : own;
}
const ownCapabilities = (assistant, eligible = false) =>
  Object.fromEntries(
    capabilityKeys.map((key) => [
      key,
      eligible && assistant.capabilities?.[key] === true,
    ]),
  );
export function personalCapabilities(assistant) {
  if (inheritsFromLead(assistant))
    return ownCapabilities({ capabilities: assistant.inherited.capabilities }, true);
  const eligible = personalEligible(assistant);
  const own = ownCapabilities(assistant, eligible);
  // A permanent member also holds what its lead shares with it now (Read images),
  // resolved on every read (lead-capability-shares.js), never its own setting.
  if (eligible)
    for (const [key, on] of Object.entries(assistant.leadCapabilities || {}))
      if (on === true && key in own) own[key] = true;
  return own;
}
/**
 * The web capabilities the owner released for a user to switch herself
 * (user-access.js). The Gateway compiles them as if they were on, so her switch
 * applies live and never needs the restart only the owner may confirm.
 */
export const releasedCapabilities = (profile) =>
  personalEligible(profile) && !inheritsFromLead(profile)
    ? (profile.userAccess?.released ?? []).filter((key) =>
        webCapabilityKeys.includes(key),
      )
    : [];
/**
 * The capabilities at least one eligible profile has switched on or released.
 * Temporary members only ever hold a subset of their lead's, so they never widen the
 * set.
 */
export function usedCapabilities(profiles = []) {
  const used = new Set();
  for (const profile of profiles) {
    if (inheritsFromLead(profile)) continue;
    for (const [key, on] of Object.entries(personalCapabilities(profile)))
      if (on) used.add(key);
    for (const key of releasedCapabilities(profile)) used.add(key);
  }
  return used;
}
/**
 * The tools an agent may hold, as grants in the order a runtime offers them: each
 * `{ tools, needs }`, or `{ mcp: true, needs }` where the agent's MCP servers' tools
 * go. `needs` names what the runtime must offer for the grant to apply: "teams" (the
 * team tools are ready), "native" (AgentPier's native tools are), "guard" (the tool
 * guard is proven) and `available:<capability>` (the runtime can serve that web
 * capability). `ssh`: the agent holds at least one SSH grant; `craft`: Craft Anything
 * rebuilds are available (installed, with their supervisor). A user agent's grants
 * never name a locked tool. grantedTools resolves them.
 */
export function toolGrants(
  assistant,
  { ssh = false, craft = false, devices = false } = {},
) {
  const capabilities = personalCapabilities(assistant);
  // A temporary member has its own memory beside the read-only copy of its lead's,
  // and gets no routines (standing jobs with tools that would outlive the team).
  const member = inheritsFromLead(assistant);
  const live = !assistant.archivedAt;
  const grant = (tools, needs = ["native"]) => ({ tools: [...tools], needs });
  const grants = [
    grant(["session_status"], []),
    ...(!assistant.teamMemberId && live ? [grant(delegationTools, ["teams"])] : []),
    ...(assistant.teamMemberId && live ? [grant(memberTeamTools, ["teams"])] : []),
    // A member writes only its own memory: the bridge refuses everything else.
    ...(capabilities.memory || member
      ? memoryTools.map((tool) =>
          grant([tool], guardedTools.includes(tool) ? ["native", "guard"] : ["native"]),
        )
      : []),
    // Its own earlier chats, read only (recallsChats).
    ...(recallsChats(assistant) ? [grant(recallTools)] : []),
    ...(capabilities.reminders
      ? [
          grant([
            "agentpier_reminder",
            ...(member ? [] : ["agentpier_routine"]),
            // Hook proposals: own agents and permanent members (agent-hook-proposals.js).
            ...(goalAgent(assistant) ? ["agentpier_hook"] : []),
          ]),
        ]
      : []),
    // Temporary members use it only to request coding runs on the parent's grant.
    ...(live ? [grant(["agentpier_workspace"])] : []),
    // Every agent may hand the owner a file from its own workspace (agent-shares.js).
    // The pinboard is the owner's: never on a user's own agent (agent-pinboard.js).
    // Cards go into the run's own chat, never from a team member (agent-cards.js).
    ...(live
      ? [
          grant([
            "agentpier_share_file",
            ...(assistant.userAccess?.mode === "own" ? [] : ["agentpier_pinboard"]),
            ...(assistant.teamMemberId ? [] : ["agentpier_card"]),
          ]),
        ]
      : []),
    // Questions to the owner in the agent's own chat: never from a team member.
    ...(live && !assistant.teamMemberId ? [grant(questionTools)] : []),
    // Work goals, SSH access proposals, coding sessions and email: own agents and
    // permanent members only (goal-turns.js, agent-ssh-proposals.js,
    // agent-coding-sessions.js, mail/agent-mail.js). Without a project with sessions
    // on, or a mail grant, the tool answers so, and a grant needs no recompile.
    ...(goalAgent(assistant)
      ? [
          grant([
            "agentpier_goal",
            "agentpier_ssh_access",
            "agentpier_coding_session",
            "agentpier_mail",
          ]),
        ]
      : []),
    // Own projects: own agents and leads, never members (agent-projects.js). An
    // agent with its own bot for other people loses it with senderLockedTools.
    ...(mayCreateProjects(assistant) ? [grant(["agentpier_project"])] : []),
    // Rebuilds for the owner (craft/agent-craft.js): as projects, while Craft Anything
    // is installed.
    ...(craft && mayCreateProjects(assistant) ? [grant(["agentpier_craft"])] : []),
    // Previews: own agents and permanent members (agent-previews.js); an agent with
    // its own bot for other people loses it with senderLockedTools.
    ...(mayOpenPreviews(assistant) ? [grant(["agentpier_preview"])] : []),
    // Android devices (agent-devices.js), while they are installed and can run on
    // this host: every agent of the owner's, members too, so a device assigned or
    // passed on later needs no new tools; what a call reaches is decided per run. An
    // agent of restricted users loses it with lockedTools, one with its own bot for
    // other people with senderLockedTools.
    ...(devices && live ? [grant(["agentpier_device"])] : []),
    // A tool whose browser or search provider the runtime lacks is withheld; the
    // browser, images and PDFs also wait for the proven tool guard.
    ...Object.entries(capabilityTools).flatMap(([key, tools]) =>
      capabilities[key]
        ? [
            grant(tools, [
              "native",
              `available:${key}`,
              ...(guardGatedCapabilities.includes(key) ? ["guard"] : []),
            ]),
          ]
        : [],
    ),
    // Paired with the entry's exec override (runtimes/openclaw/openclaw-config/shell.js).
    ...(personalShell(assistant) !== "off" ? [grant(shellTools)] : []),
    ...(live ? [{ mcp: true, needs: ["native"] }] : []),
    ...(ssh && (personalEligible(assistant) || (member && assistant.inherited.ssh))
      ? [grant(["agentpier_ssh"])]
      : []),
  ];
  if (!isUserAgent(assistant)) return grants;
  return grants.map((entry) =>
    entry.mcp
      ? entry
      : { ...entry, tools: entry.tools.filter((t) => !lockedTools.includes(t)) },
  );
}

/**
 * The tool names `grants` (toolGrants) yield for what the runtime offers now:
 * `teamsReady`, `nativeReady`, `writeGuard` (the proven tool guard), `available`
 * (webToolsAvailability: false withholds a capability) and `mcpTools`, the agent's
 * MCP tool globs.
 */
export function grantedTools(
  grants,
  { teamsReady, nativeReady, writeGuard = false, available = {}, mcpTools = [] } = {},
) {
  const met = (need) =>
    need === "teams"
      ? teamsReady
      : need === "native"
        ? nativeReady
        : need === "guard"
          ? writeGuard
          : available[need.slice("available:".length)] !== false;
  return grants.flatMap((grant) =>
    grant.needs.every(met) ? (grant.mcp ? [...mcpTools] : grant.tools) : [],
  );
}

/**
 * The tool names an agent holds now: its grants (toolGrants) for what the runtime
 * offers (grantedTools).
 */
export function profileTools(
  assistant,
  teamsReady,
  nativeReady,
  writeGuard = false,
  available = {},
  // `<name>__*` globs of the MCP servers bound to this agent (mcpSections).
  mcpTools = [],
  // The agent holds at least one SSH grant (assistant-access.js hasSshGrants).
  ssh = false,
  // Craft Anything rebuilds are available (toolGrants).
  craft = false,
  // Android devices are installed and can run on this host (toolGrants).
  devices = false,
) {
  return grantedTools(toolGrants(assistant, { ssh, craft, devices }), {
    teamsReady,
    nativeReady,
    writeGuard,
    available,
    mcpTools,
  });
}
