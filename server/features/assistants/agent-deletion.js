import { sshLockNames } from "../ssh/ssh-execution-lock.js";
import fs from "node:fs";
import path from "node:path";
import { agentProfileName } from "./browser-profile-names.js";
import { agentHolder } from "../providers/model-access.js";
import {
  agentHosts,
  hostConnection,
  ownProcess,
  runtimeFor,
} from "./runtimes/runtime-for.js";

/**
 * What a permanent delete of an archived agent removes (AGENTPIER-260), store by
 * store. Every step may run again: a start resumes a delete a crash interrupted
 * (agent-lifecycle.js resume), so each one removes what is still there and never
 * fails on what is gone. Project memory, pipeline and coding runs and the coding
 * sessions it started (only its ownership records go),
 * worktrees, shared projects, the audit log and backups are not the agent's and stay.
 */

const managed = new Set(["AGENTS.md", "SOUL.md", "IDENTITY.md", "BOOTSTRAP.md"]);
const memoryNames = new Set(["MEMORY.md", "USER.md"]);

/**
 * The tables a delete reaches, per database. Several are created by their feature on
 * first use, so a database may lack one; a table outside these lists is never touched
 * (tests/integration/agent-archive-delete.test.js checks the lists against the real
 * schemas).
 */
export const agentTables = [
  "assistants",
  "conversations",
  "requests",
  "attempts",
  "attempt_reviews",
  "messages",
  "queued_messages",
  "agent_attachments",
  "assistant_memory_notes",
  "assistant_memory_archive",
  "assistant_memory_reviews",
  "assistant_routine_results",
  "assistant_routine_events",
  "assistant_long_chat_dismissals",
  "assistant_model_hint_dismissals",
  "assistant_member_long_chats",
  "assistant_reminder_bindings",
  "assistant_hooks",
  "assistant_hook_events",
  "assistant_actions",
  "assistant_exec_commands",
  "assistant_access",
  "assistant_lead_shares",
  "assistant_team_records",
  "agent_coding_sessions",
  "agent_created_projects",
  "agent_pinboard_lists",
  "agent_pinboard_entries",
  "agent_pinboard_changes",
  "agent_cards",
  "agent_card_notes",
  "agent_mail_cursors",
  "agent_mail_draft_files",
];
export const channelTables = ["channel_follow_ups"];

const hasTable = (db, table) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
function remove(db, table, where, ...args) {
  if (![...agentTables, ...channelTables].includes(table))
    throw new Error(`Unknown table ${table}`);
  if (hasTable(db, table)) db.prepare(`DELETE FROM ${table} WHERE ${where}`).run(...args);
}
// Agent ids are UUIDs and their runtime ids `ap-<uuid>`; nothing else names a folder.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function assertAgentIds(agent) {
  if (!uuid.test(agent?.id || "") || agent.runtimeAgentId !== `ap-${agent.id}`)
    throw Object.assign(new Error("Invalid agent id"), { code: "AGENT_ID_INVALID" });
}
const count = (db, table, where, ...args) =>
  hasTable(db, table)
    ? db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args).n
    : 0;

/** The folders AgentPier and OpenClaw keep for the agent. */
export function agentFolders(paths, agent) {
  const profile = agentProfileName(agent.id);
  return [
    path.join(paths.workspaces, agent.id),
    // Files the agent shared with its chats (agent-share-store.js).
    path.join(path.dirname(paths.workspaces), "shares", agent.id),
    // A Hermes agent's chat uploads (chat-file-folders.js).
    path.join(path.dirname(paths.workspaces), "chat-files", agent.id),
    // Dreaming's copies of its memory (dreaming-backups.js).
    path.join(paths.root, "memory-backups", agent.runtimeAgentId),
    // OpenClaw's agent state: sessions, transcripts and their archives.
    path.join(paths.state, "agents", agent.runtimeAgentId),
    // Its memory wiki's vault (runtimes/openclaw/openclaw-config/memory-wiki.js).
    path.join(paths.state, "wiki", agent.runtimeAgentId),
    ...(profile ? [path.join(paths.state, "browser", profile)] : []),
  ];
}

// Regular files below `dir`, never through a link; read without blocking.
async function files(dir, relative = "") {
  let entries = [];
  try {
    entries = await fs.promises.readdir(path.join(dir, relative), {
      withFileTypes: true,
    });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) found.push(...(await files(dir, name)));
    else if (entry.isFile()) found.push(name);
  }
  return found;
}

/**
 * What the owner loses, as counts: chats, routines (reminders, routines, check-ins
 * and hooks), notes and memory files, other workspace files, and the temporary
 * members deleted with a lead.
 */
export async function deletionCounts({ assistants, paths }, agents) {
  const db = assistants.store.db;
  const totals = { chats: 0, routines: 0, memoryFiles: 0, workspaceFiles: 0 };
  for (const agent of agents) {
    totals.chats += assistants.store
      .listConversations()
      .filter((c) => c.assistantId === agent.id).length;
    totals.routines +=
      count(
        db,
        "assistant_reminder_bindings",
        "assistant_id=? AND json_extract(body,'$.state') NOT IN ('removed','revoked')",
        agent.id,
      ) + count(db, "assistant_hooks", "assistant_id=?", agent.id);
    if (!paths?.workspaces) continue;
    for (const file of await files(path.join(paths.workspaces, agent.id))) {
      const [top] = file.split(path.sep);
      if (memoryNames.has(file) || top === "memory") totals.memoryFiles++;
      else if (!managed.has(file) && top !== ".agentpier") totals.workspaceFiles++;
    }
  }
  return { ...totals, members: agents.length - 1 };
}

/**
 * The agent in the running Gateway: OpenClaw's own journaled `agents.delete` drops
 * its configuration entry, every cron job of the agent (AgentPier's reminders,
 * routines and check-ins, and jobs it made itself) and its exec approvals. Its files
 * stay for the purge below: with `deleteFiles` OpenClaw would move them into a trash
 * folder instead of deleting them. An agent the Gateway no longer lists is done.
 * `runtime` is the runtime supervisor; both calls go through the agents sub-port.
 */
export async function removeFromGateway(runtime, runtimeAgentId) {
  // The delete goes to the Gateway that listed the agent, never to a newer one.
  const port = runtimeFor(null, runtime).agents.on(hostConnection(runtime));
  const { agents = [] } = await port.list();
  if (agents.some((entry) => entry.id === runtimeAgentId))
    await port.delete({ agentId: runtimeAgentId, deleteFiles: false });
}

// Its rows in the agents' database, children before the rows they reference.
function removeRows(db, id) {
  const chats = "SELECT id FROM conversations WHERE assistant_id=?";
  const requests = `SELECT id FROM requests WHERE conversation_id IN (${chats})`;
  db.exec("BEGIN IMMEDIATE");
  try {
    remove(
      db,
      "attempt_reviews",
      `attempt_id IN (SELECT id FROM attempts WHERE request_id IN (${requests}))`,
      id,
    );
    remove(db, "attempts", `request_id IN (${requests})`, id);
    remove(
      db,
      "assistant_team_records",
      `kind='context' AND id IN (SELECT 'context:' || id FROM requests WHERE conversation_id IN (${chats}))`,
      id,
    );
    remove(db, "requests", `conversation_id IN (${chats})`, id);
    for (const table of [
      "messages",
      "queued_messages",
      "assistant_memory_notes",
      "assistant_routine_results",
      "assistant_long_chat_dismissals",
      "assistant_model_hint_dismissals",
    ])
      remove(db, table, `conversation_id IN (${chats})`, id);
    remove(
      db,
      "assistant_member_long_chats",
      `member_id=? OR conversation_id IN (${chats})`,
      id,
      id,
    );
    remove(
      db,
      "assistant_team_records",
      `kind='work-goal' AND json_extract(body,'$.conversationId') IN (${chats})`,
      id,
    );
    remove(db, "agent_attachments", "assistant_id=?", id);
    remove(db, "conversations", "assistant_id=?", id);
    remove(
      db,
      "assistant_routine_events",
      "binding_id IN (SELECT id FROM assistant_reminder_bindings WHERE assistant_id=?)",
      id,
    );
    remove(db, "assistant_reminder_bindings", "assistant_id=?", id);
    remove(db, "assistant_hook_events", "assistant_id=?", id);
    remove(db, "assistant_hooks", "assistant_id=?", id);
    // Pending approvals, and its SSH and SFTP jobs with their results; a member's
    // requests waiting on its lead (member grants, coding) as well.
    remove(
      db,
      "assistant_actions",
      "assistant_id=? OR json_extract(body,'$.payload.memberId')=? OR json_extract(body,'$.memberId')=?",
      id,
      id,
      id,
    );
    // The entries archived from its memory (memory-archive.js).
    remove(db, "assistant_memory_archive", "assistant_id=?", id);
    // A memory review card naming it, with its entries (memory-reviews.js).
    remove(
      db,
      "assistant_memory_reviews",
      "EXISTS (SELECT 1 FROM json_each(body,'$.agents') WHERE json_extract(value,'$.assistantId')=?) OR json_extract(body,'$.chatAgentId')=?",
      id,
      id,
    );
    // Its remembered shell commands (exec-remembered.js).
    remove(db, "assistant_exec_commands", "assistant_id=?", id);
    // Grants: projects, SSH, secrets and GitHub.
    remove(db, "assistant_access", "assistant_id=?", id);
    remove(db, "assistant_lead_shares", "member_assistant_id=? OR lead_id=?", id, id);
    // Which coding sessions it started; the sessions keep running as the owner's.
    remove(db, "agent_coding_sessions", "assistant_id=?", id);
    // Which projects it created; the projects stay the owner's.
    remove(db, "agent_created_projects", "assistant_id=?", id);
    // Its pinboard: lists with their entries, and the change records (agent-pinboard-store.js).
    remove(db, "agent_pinboard_entries", "assistant_id=?", id);
    remove(db, "agent_pinboard_lists", "assistant_id=?", id);
    remove(db, "agent_pinboard_changes", "assistant_id=?", id);
    // Its cards in its chats and the card notes its turns carried (agent-card-store.js).
    remove(db, "agent_cards", "assistant_id=?", id);
    remove(db, "agent_card_notes", "assistant_id=?", id);
    // Its "new mail since last check" positions (mail/agent-mail.js).
    remove(db, "agent_mail_cursors", "assistant_id=?", id);
    // Where the files it attached to its mail drafts came from.
    remove(db, "agent_mail_draft_files", "assistant_id=?", id);
    // A lead's teams, member records and requests with their texts; its policy; a
    // member's own record and the lead's requests to it or from it.
    const toMember =
      "kind='lead-request' AND (json_extract(body,'$.memberId')=? OR json_extract(body,'$.memberAssistantId')=? OR json_extract(body,'$.fromMemberId')=?)";
    remove(
      db,
      "assistant_team_records",
      `kind='text' AND parent_id IN (SELECT id FROM assistant_team_records WHERE ${toMember})`,
      id,
      id,
      id,
    );
    remove(db, "assistant_team_records", toMember, id, id, id);
    remove(
      db,
      "assistant_team_records",
      "kind='text' AND parent_id IN (SELECT id FROM assistant_team_records WHERE parent_id=?)",
      id,
    );
    remove(
      db,
      "assistant_team_records",
      "parent_id=? OR id=? OR id=?",
      id,
      id,
      `policy:${id}`,
    );
    remove(db, "assistants", "id=?", id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Removes one agent marked `deleting` everywhere; safe to run again. */
export async function purgeAgent(services, agent, channelIds = []) {
  const { assistants, channels, mcpServers, paths, dataDir } = services;
  assertAgentIds(agent);
  await assistants.browsers?.stopAgent?.(agent.id).catch(() => {});
  // A Hermes agent's process set stops and its HOME, HERMES_HOME and work folders
  // go (hermes-fleet.js); OpenClaw's entry and jobs go through its Gateway.
  if (ownProcess(agent)) await agentHosts(assistants.runtime, agent).remove(agent);
  else await removeFromGateway(assistants.runtime, agent.runtimeAgentId);
  // Its Telegram channels with their inbox, pending outbox and follow-ups
  // (channels.sqlite); the ids were recorded with the mark, so a resume finds them.
  const own = (channels?.store.list() || []).filter((c) => c.assistantId === agent.id);
  for (const channelId of new Set([...channelIds, ...own.map((c) => c.id)]))
    if (channels?.store.db)
      remove(channels.store.db, "channel_follow_ups", "channel_id=?", channelId);
  for (const channel of own) await channels.forget(channel.id);
  // Its own bot for other people (telegram-senders.js): the row with its token, or its
  // marker and vault record. Archive and delete refuse an agent while a bot is stored,
  // but older data may still hold one. A Gateway that still runs it restarts without it
  // (TelegramSenders converge); a Hermes agent's grants go with its holder below.
  if (await channels?.nativeBots?.discard(agent.id))
    assistants.telegramSenders?.schedule?.(0);
  try {
    mcpServers?.setBindings("agent", agent.id, []);
  } catch {
    /* A store without bindings for it. */
  }
  // Folders first: the record that finds them goes last.
  if (paths)
    for (const folder of agentFolders(paths, agent))
      fs.rmSync(folder, { recursive: true, force: true });
  // Its SSH execution locks (agent-ssh.js sshLockNames).
  if (dataDir)
    for (const name of sshLockNames(agent.id))
      for (const suffix of ["", "-wal", "-shm"])
        fs.rmSync(path.join(dataDir, "ssh", "agents", `${name}${suffix}`), {
          force: true,
        });
  // Its shell's GitHub folder and broker access token with its gh socket; what fails
  // here goes with the next GitHub refresh (agent-github.js sweep).
  await services
    .github?.()
    ?.discardAgent?.(agent.id)
    .catch(() => {});
  // Its model door access token (an agent on a process set of its own has one); what
  // fails here goes at the next start (model-access.js keepModelHolders).
  await services.modelAccess?.revoke(agentHolder(agent.id)).catch(() => {});
  removeRows(assistants.store.db, agent.id);
  assistants.config?.applied?.delete(agent.id);
}
