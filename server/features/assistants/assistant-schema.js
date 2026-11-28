import { DEFAULT_RUNTIME } from "./runtimes/agent-runtime.js";

export function migrateAssistants(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assistants (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, assistant_id TEXT NOT NULL REFERENCES assistants(id), session_key TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id), client_key TEXT NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(conversation_id,client_key));
    CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id), runtime_run_id TEXT, state TEXT NOT NULL, evidence TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS attempt_reviews (attempt_id TEXT PRIMARY KEY REFERENCES attempts(id), reviewed_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS attempts_request ON attempts(request_id);
    CREATE INDEX IF NOT EXISTS requests_conversation_created ON requests(conversation_id, created_at);
    CREATE TABLE IF NOT EXISTS messages (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id), body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_attachments (id TEXT PRIMARY KEY, assistant_id TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id), request_id TEXT, position INTEGER, body TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS agent_attachments_conversation ON agent_attachments(conversation_id, request_id);
    CREATE TABLE IF NOT EXISTS queued_messages (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id), client_key TEXT NOT NULL, text TEXT NOT NULL, team_allowed INTEGER NOT NULL, attachments TEXT NOT NULL, state TEXT NOT NULL, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_append TEXT, deliverable_since INTEGER, retrying INTEGER NOT NULL DEFAULT 0, origin TEXT);
    CREATE TABLE IF NOT EXISTS openclaw_overrides (path TEXT PRIMARY KEY, value TEXT NOT NULL, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS runtime_settings (runtime TEXT NOT NULL, field TEXT NOT NULL, value TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY (runtime, field));
  `);
  // Queue tables made by earlier builds of this change lack the later columns.
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(queued_messages)")
      .all()
      .map((c) => c.name),
  );
  for (const [name, type] of [
    ["last_append", "TEXT"],
    ["deliverable_since", "INTEGER"],
    ["retrying", "INTEGER NOT NULL DEFAULT 0"],
    // Whose message it is when AgentPier queued it itself (queued-messages.js).
    ["origin", "TEXT"],
  ])
    if (!columns.has(name))
      db.exec(`ALTER TABLE queued_messages ADD COLUMN ${name} ${type}`);
  // Agents from before the runtime field run on OpenClaw (ADR 0006, decision 1). A
  // team member records none: it runs on its lead's runtime (assistant-store.js).
  db.prepare(
    "UPDATE assistants SET body=json_set(body,'$.runtime',?) WHERE json_extract(body,'$.runtime') IS NULL AND json_extract(body,'$.teamMemberId') IS NULL",
  ).run(DEFAULT_RUNTIME);
}
