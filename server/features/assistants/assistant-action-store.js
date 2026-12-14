import { rememberedCommands } from "./exec-remembered.js";
import { randomUUID } from "node:crypto";
import { assistantProblem } from "./assistant-validation.js";
import { digest } from "./assistant-access.js";
export const actionTerminal = new Set([
  "completed",
  "failed",
  "cancelled",
  "declined",
  "expired",
  "reviewed",
]);
/**
 * Whether an action's `expiresAt` has passed. Null never expires: an escalated
 * session prompt waits as long as the prompt does (session-escalations.js).
 */
export const expired = (expiresAt, now = Date.now()) =>
  expiresAt !== null && expiresAt !== undefined && expiresAt < now;
/** The patch that removes a memory write's title and content. */
export function memoryRedaction(payload) {
  return {
    payload: { ...payload, title: "", content: "" },
    diagnostic: "MEMORY_FORGOTTEN",
  };
}
export class AssistantActionStore {
  constructor(db) {
    this.db = db;
    // Counts writes; `onWrite(...rows)` hears every written row (AssistantWorkflows
    // re-reads the chat feeds of the agents these rows belong to).
    this.writes = 0;
    this.onWrite = null;
    db.exec(
      "CREATE TABLE IF NOT EXISTS assistant_actions(id TEXT PRIMARY KEY,assistant_id TEXT NOT NULL REFERENCES assistants(id),operation_key TEXT UNIQUE NOT NULL,body TEXT NOT NULL)",
    );
    // agentsOfRun runs on every saved pipeline run while an action topic is watched;
    // only the few actions that started a run are indexed.
    db.exec(
      "CREATE INDEX IF NOT EXISTS assistant_actions_run ON assistant_actions(json_extract(body,'$.runId')) WHERE json_extract(body,'$.runId') IS NOT NULL",
    );
    // open(), awaiting() and the approval counts run every second or on every list
    // read, and nearly every stored action is settled: without these the JSON of
    // each one was parsed again each time.
    db.exec(
      "CREATE INDEX IF NOT EXISTS assistant_actions_unsettled ON assistant_actions(id) WHERE json_extract(body,'$.settled') IS NOT 1",
    );
    db.exec(
      "CREATE INDEX IF NOT EXISTS assistant_actions_awaiting ON assistant_actions(json_extract(body,'$.expiresAt')) WHERE json_extract(body,'$.state')='awaiting_approval'",
    );
    // The exact commands the owner always allowed, beside the exec actions.
    rememberedCommands(db);
    for (const a of this.list())
      if (a.state === "executing") this.patch(a.id, { state: "unknown" });
  }
  list(id) {
    return this.db
      .prepare(
        `SELECT body FROM assistant_actions${id ? " WHERE assistant_id=?" : ""} ORDER BY rowid`,
      )
      .all(...(id ? [id] : []))
      .map((r) => JSON.parse(r.body));
  }
  // Actions that still need work: non-terminal ones, and terminal ones whose
  // notifications or follow-up events are not settled yet.
  // `+rowid` sorts the few matches; a plain `rowid` would walk the whole table.
  open() {
    return this.db
      .prepare(
        "SELECT body FROM assistant_actions WHERE json_extract(body,'$.settled') IS NOT 1 ORDER BY +rowid",
      )
      .all()
      .map((r) => JSON.parse(r.body));
  }
  // Approvals the owner still has to decide, per agent. Team coding requests are stored
  // on the parent agent with a teamId. A member's shell request in a turn its lead
  // delegated (leadAssistantId) waits in both chats, so it counts for both. Expiry is
  // applied lazily elsewhere, so it is checked here as well.
  // `include({conversationId})` keeps out what the viewer may not see (a user's).
  awaitingCounts(now = Date.now(), include = () => true) {
    const counts = {};
    const rows = this.db
      .prepare(
        "SELECT assistant_id, json_extract(body,'$.conversationId') AS conversation_id, json_extract(body,'$.teamId') AS team_id, json_extract(body,'$.leadAssistantId') AS lead_id, json_extract(body,'$.expiresAt') AS expires_at FROM assistant_actions WHERE json_extract(body,'$.state')='awaiting_approval'",
      )
      .all();
    const count = (id) => (counts[id] ??= { own: 0, team: 0 });
    for (const r of rows) {
      if (r.expires_at != null && r.expires_at <= now) continue;
      if (!include({ conversationId: r.conversation_id })) continue;
      if (r.team_id) count(r.assistant_id).team++;
      else count(r.assistant_id).own++;
      if (r.lead_id) count(r.lead_id).team++;
    }
    return counts;
  }
  // Every approval the owner still has to decide, oldest first, for the owner's inbox;
  // expired ones are left out as in awaitingCounts.
  awaiting(now = Date.now()) {
    return this.db
      .prepare(
        "SELECT body FROM assistant_actions WHERE json_extract(body,'$.state')='awaiting_approval' AND (json_extract(body,'$.expiresAt') IS NULL OR json_extract(body,'$.expiresAt')>?) ORDER BY +rowid",
      )
      .all(now)
      .map((r) => JSON.parse(r.body));
  }
  // The conversations an action still owes a follow-up turn once its turn has ended:
  // an allowed SSH command or SFTP job whose call returned before it ran or finished
  // (agent-ssh-approvals.js, agent-sftp-approvals.js),
  // a team member's coding run its team summary may list as pending (team-coding.js)
  // and a project-knowledge write that was not saved (memory-follow-up.js).
  owingConversations() {
    return this.db
      .prepare(
        `SELECT DISTINCT json_extract(body,'$.conversationId') AS id FROM assistant_actions
         WHERE json_extract(body,'$.settled') IS NOT 1 AND (
           (json_extract(body,'$.payload.action') IN ('ssh','sftp') AND json_extract(body,'$.followUp')=1
             AND json_extract(body,'$.followUpSent') IS NULL
             AND (json_extract(body,'$.state') IN ('approved','executing','completed','failed')
               OR (json_extract(body,'$.payload.action')='sftp'
                 AND json_extract(body,'$.state')='cancelled')))
           OR (json_extract(body,'$.payload.action')='coding_start'
             AND json_extract(body,'$.requestedBy') IS NOT NULL
             AND json_extract(body,'$.parentResult') IS NULL
             AND json_extract(body,'$.state') NOT IN ('awaiting_approval','unknown'))
           OR (json_extract(body,'$.codingStartPending')=1
             AND json_extract(body,'$.codingStartDelivered') IS NULL)
           OR (json_extract(body,'$.payload.action')='memory_write'
             AND json_extract(body,'$.memoryFollowUp') IS NULL
             AND json_extract(body,'$.state') IN ('declined','expired','failed','cancelled')))`,
      )
      .all()
      .map((r) => r.id)
      .filter(Boolean);
  }
  // Members' requests still waiting in turns this lead delegated, and their allowed SSH
  // commands and SFTP jobs while they run, as the member's own chat shows them.
  delegated(leadId) {
    return this.db
      .prepare(
        "SELECT body FROM assistant_actions WHERE json_extract(body,'$.leadAssistantId')=? AND (json_extract(body,'$.state')='awaiting_approval' OR (json_extract(body,'$.state')='executing' AND json_extract(body,'$.payload.action') IN ('ssh','sftp'))) ORDER BY rowid",
      )
      .all(leadId)
      .map((r) => JSON.parse(r.body));
  }
  // Coding and memory requests for a project that are not started yet: the actions
  // whose authority is the project grant. SSH and exec cards name a project too, but
  // their SSH grant or the Gateway decides them.
  unstarted(projectId) {
    return this.db
      .prepare(
        "SELECT body FROM assistant_actions WHERE json_extract(body,'$.payload.projectId')=? AND json_extract(body,'$.payload.action') IN ('coding_start','memory_write') AND json_extract(body,'$.state') IN ('awaiting_approval','approved') ORDER BY rowid",
      )
      .all(projectId)
      .map((r) => JSON.parse(r.body));
  }
  /** The agents with an action that started pipeline run `runId`. */
  agentsOfRun(runId) {
    return this.db
      .prepare(
        "SELECT DISTINCT assistant_id AS id FROM assistant_actions WHERE json_extract(body,'$.runId')=?",
      )
      .all(runId)
      .map((r) => r.id);
  }
  get(id) {
    const r = this.db.prepare("SELECT body FROM assistant_actions WHERE id=?").get(id);
    if (!r) throw assistantProblem("notFound", 404);
    return JSON.parse(r.body);
  }
  // The action reserved under an operation key, or null.
  byKey(key) {
    const r = this.db
      .prepare("SELECT body FROM assistant_actions WHERE operation_key=?")
      .get(String(key));
    return r ? JSON.parse(r.body) : null;
  }
  reserve(record) {
    const hash = digest({
      assistantId: record.assistantId,
      payload: record.payload,
      origin: record.origin,
    });
    const old = this.db
      .prepare("SELECT body FROM assistant_actions WHERE operation_key=?")
      .get(record.key);
    if (old) {
      const a = JSON.parse(old.body);
      if (a.hash !== hash) throw assistantProblem("conflict", 409);
      return a;
    }
    const a = {
      ...record,
      hash,
      id: randomUUID(),
      revision: 1,
      createdAt: new Date().toISOString(),
      // An exec approval carries the Gateway's own expiry; null never expires.
      expiresAt:
        record.expiresAt === null ? null : (record.expiresAt ?? Date.now() + 86400000),
    };
    this.db
      .prepare("INSERT INTO assistant_actions VALUES(?,?,?,?)")
      .run(a.id, a.assistantId, a.key, JSON.stringify(a));
    this.written(a);
    return a;
  }
  patch(id, values) {
    const a = this.get(id),
      // When it last moved; the inbox lists one that stopped moving (inbox-sources.js).
      next = {
        ...a,
        ...values,
        revision: a.revision + 1,
        updatedAt: new Date().toISOString(),
      };
    const update = () =>
      this.db
        .prepare("UPDATE assistant_actions SET body=? WHERE id=?")
        .run(JSON.stringify(next), id);
    // A revision of an SSH row may hold its exact command (agent-ssh-approvals.js):
    // the copy this update frees is overwritten, so no free space keeps it.
    if (a.payload?.action === "ssh" && typeof a.payload.command === "string")
      this.secureDelete(update);
    else update();
    this.written(a, next);
    return next;
  }
  /** Runs `operation` with secure_delete, restoring the previous setting. */
  secureDelete(operation) {
    const previous = this.db.prepare("PRAGMA secure_delete").get().secure_delete;
    this.db.exec("PRAGMA secure_delete=ON");
    try {
      return operation();
    } finally {
      this.db.exec(`PRAGMA secure_delete=${previous ? "ON" : "OFF"}`);
    }
  }
  /** Empties the write-ahead log, best effort: a busy reader leaves it for later. */
  checkpoint() {
    try {
      this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    } catch {
      // The next checkpoint (SQLite's own or a later redaction) writes it back.
    }
  }
  written(...rows) {
    this.writes++;
    this.onWrite?.(...rows);
  }
  /**
   * Clears title and content of agent memory writes that stored an entry an owner
   * forgot (memory-forget.js), with secure_delete so the old text is overwritten. A
   * write still waiting for approval is cancelled. Returns the IDs of every memory
   * write that held forgotten text, already redacted ones included, so their channel
   * notices can be redacted as well.
   */
  redactMemoryWrites(entryIds) {
    const forgotten = new Set(entryIds);
    const held = this.db
      .prepare(
        "SELECT body FROM assistant_actions WHERE json_extract(body,'$.payload.action')='memory_write'",
      )
      .all()
      .map((r) => JSON.parse(r.body))
      .filter(
        (a) =>
          a.diagnostic === "MEMORY_FORGOTTEN" ||
          forgotten.has(a.result?.id) ||
          forgotten.has(a.payload.id),
      );
    const rows = held.filter((a) => a.diagnostic !== "MEMORY_FORGOTTEN");
    const ids = held.map((a) => a.id);
    if (!rows.length) return ids;
    this.secureDelete(() => {
      for (const a of rows)
        this.patch(a.id, {
          ...memoryRedaction(a.payload),
          ...(["awaiting_approval", "approved"].includes(a.state)
            ? { state: "cancelled" }
            : {}),
        });
      this.db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    });
    return ids;
  }
  // Trusted SSH runs and SFTP jobs (`action`) keep only their newest rows per agent;
  // the audit keeps the rest. A job still running keeps its row.
  pruneTrusted(assistantId, action, keep) {
    const trusted =
      "assistant_id=? AND json_extract(body,'$.payload.action')=? AND json_extract(body,'$.payload.trusted')=1";
    const { changes } = this.db
      .prepare(
        `DELETE FROM assistant_actions WHERE ${trusted} AND json_extract(body,'$.state')!='executing' AND rowid NOT IN (SELECT rowid FROM assistant_actions WHERE ${trusted} ORDER BY rowid DESC LIMIT ?)`,
      )
      .run(assistantId, action, assistantId, action, keep);
    if (changes) this.written({ assistantId });
  }
}
