// An OpenCode session's history as AgentPier reads it: ProviderHistory with the fake
// server of 2.7.0 (opencode-server-fixture.js) as the session's running server, and
// the database that 2.7.0 would have written once that is gone.
// The recorded session comes from tests/fixtures/opencode2: made with a real 2.7.0 and
// a scripted model, only the project folder replaced (`/work`).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { ProviderHistory } from "../../server/features/chat/provider-history.js";
import { fakeOpenCodeServer } from "./opencode-server-fixture.js";

export const NATIVE = "ses_fixtureparent0000000000000";
const recorded = (name) =>
  JSON.parse(
    fs.readFileSync(new URL(`../fixtures/opencode2/${name}.json`, import.meta.url)),
  );
export const recordedMessages = () => recorded("messages");
/** `{ info, children, child }`: the session, its subagents and one of them exported. */
export const recordedSession = () => recorded("session");

export const user = (id, text = id, extra = {}) => ({
  id: `msg_${id}`,
  time: { created: 1000 },
  type: "user",
  text,
  ...extra,
});
export const reply = (id, content = [{ type: "text", text: id }], extra = {}) => ({
  id: `msg_${id}`,
  time: { created: 2000, completed: 3000 },
  type: "assistant",
  agent: "build",
  model: { providerID: "spike", id: "spike-model" },
  content,
  tokens: { input: 42, output: 5, reasoning: 0, cache: { read: 3, write: 0 } },
  ...extra,
});

// `session list`, which brings an OpenCode 1 database up to date on the way.
const cliSource = `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
const dir = path.dirname(process.argv[1]);
fs.appendFileSync(
  path.join(dir, "calls"),
  JSON.stringify({ args: process.argv.slice(2), pid: process.pid, config: process.env.XDG_CONFIG_HOME }) + "\\n",
);
if (fs.existsSync(path.join(dir, "broken"))) process.exit(1);
if (fs.existsSync(path.join(dir, "slow"))) await new Promise((r) => setTimeout(r, 60000));
const file = path.join(process.env.XDG_DATA_HOME, "opencode", "opencode.db");
fs.rmSync(file, { force: true });
fs.copyFileSync(path.join(dir, "migrated.db"), file);
console.log("[]");
`;

/** The tables of 2.7.0 that AgentPier reads, as it creates them (without foreign keys). */
const SCHEMA = `
  CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text,
    directory text NOT NULL, title text, cost real DEFAULT 0 NOT NULL,
    tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL,
    tokens_reasoning integer DEFAULT 0 NOT NULL,
    tokens_cache_read integer DEFAULT 0 NOT NULL,
    tokens_cache_write integer DEFAULT 0 NOT NULL, revert text, agent text, model text,
    time_created integer NOT NULL, time_updated integer NOT NULL, time_busy integer,
    time_idle integer, time_archived integer, idle_outcome text);
  CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL,
    type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL,
    time_updated integer NOT NULL, data text NOT NULL);
  CREATE UNIQUE INDEX session_message_session_seq_idx ON session_message (session_id, seq);
  CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL,
    ordinal integer NOT NULL, type text NOT NULL, call_id text,
    time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL,
    PRIMARY KEY (message_id, ordinal));
  CREATE TABLE migration (id text PRIMARY KEY, time_completed integer NOT NULL);
  INSERT INTO migration VALUES ('20261029002625_session_part', 1);`;

const json = (value) => (value === undefined ? null : JSON.stringify(value));

/** Writes `sessions` (`{ info, messages }`) to a new database the way 2.7.0 does. */
export function writeOpenCodeDatabase(file, sessions) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.rmSync(file, { force: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const insert = (table, row) => {
    const names = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${names}) VALUES (${names.map(() => "?")})`).run(
      ...Object.values(row).map((value) => value ?? null),
    );
  };
  for (const { info, messages } of sessions) {
    if (typeof info.id !== "string") continue;
    insert("session_v2", {
      id: info.id,
      project_id: info.projectID,
      parent_id: info.parentID,
      directory: info.location.directory,
      title: info.title,
      cost: info.cost,
      tokens_input: info.tokens.input,
      tokens_output: info.tokens.output,
      tokens_reasoning: info.tokens.reasoning,
      tokens_cache_read: info.tokens.cache.read,
      tokens_cache_write: info.tokens.cache.write,
      revert: json(info.revert),
      agent: info.agent,
      model: json(info.model),
      time_created: info.time.created,
      time_updated: info.time.updated,
      time_busy: info.time.busy,
      time_idle: info.time.idle,
      time_archived: info.time.archived,
      idle_outcome: info.outcome,
    });
    const stored = messages.filter((message) => typeof message?.id === "string");
    stored.forEach(({ id, type, content, ...data }, seq) => {
      const at = { time_created: data.time.created, time_updated: data.time.created };
      const parts = Array.isArray(content) ? content : [];
      insert("session_message", {
        id,
        session_id: info.id,
        type,
        seq,
        ...at,
        data: json({ ...data, ...(content && { content: [] }) }),
      });
      parts.forEach(({ type: kind, id: call, ...part }, ordinal) =>
        insert("session_part", {
          message_id: id,
          session_id: info.id,
          ordinal,
          type: kind,
          call_id: call,
          ...at,
          data: json(part),
        }),
      );
    });
  }
  db.close();
}

export async function openCodeHistory(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "opencode-history-")),
  );
  const folder = (name) => {
    fs.mkdirSync(path.join(root, name));
    return path.join(root, name);
  };
  const [home, cwd, bin] = ["home", "project", "bin"].map(folder);
  const accounts = new AccountStore({ dataDir: path.join(root, "data"), home });
  const server = await fakeOpenCodeServer({ directory: cwd, password: "a".repeat(64) });
  let state = { url: server.url, password: server.password, pid: process.pid };
  const history = new ProviderHistory({
    accounts,
    home,
    serverState: (id) => (id === session.id ? state : null),
  });
  const session = {
    id: "local",
    tool: "opencode",
    accountId: accounts.create({ name: "one", tool: "opencode" }).id,
    cwd,
    status: "running",
  };
  const cli = path.join(bin, "opencode.mjs");
  fs.writeFileSync(cli, cliSource, { mode: 0o700 });
  history.executable = () => cli;
  t.after(async () => {
    await history.close();
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const database = path.join(
    history.environment(session).XDG_DATA_HOME,
    "opencode",
    "opencode.db",
  );
  const add = (info = {}, messages = []) => {
    const id = info.id ?? NATIVE;
    const time = { created: 1, updated: 2 };
    server.sessions.set(id, {
      info: {
        id,
        projectID: "global",
        title: "Fixture",
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time,
        ...info,
        location: info.location ?? { directory: cwd },
      },
      messages,
      permissions: [],
      forms: [],
      inbox: [],
      running: false,
    });
    return server.sessions.get(id);
  };
  const calls = () => {
    const file = path.join(bin, "calls");
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);
  };
  return {
    root,
    cwd,
    server,
    history,
    session,
    add,
    /** The CLI's calls so far, as `{ args, pid, config }`. */
    calls,
    database,
    /** Points the session's server elsewhere, or nowhere. */
    serve: (next) => (state = next),
    /** From now on the CLI does not come to an end. */
    stallCli: () => fs.writeFileSync(path.join(bin, "slow"), ""),
    /** From now on the CLI fails. */
    breakCli: () => fs.writeFileSync(path.join(bin, "broken"), ""),
    /** Stores the sessions as they are; the session's server goes unless `running`. */
    store({ running = false } = {}) {
      writeOpenCodeDatabase(database, server.sessions.values());
      if (running) return;
      state = null;
      session.status = "stopped";
    },
    /** Changes the stored data by hand. */
    alter(sql) {
      const db = new DatabaseSync(database);
      db.exec(sql);
      db.close();
    },
    /**
     * As `store()`, but in the tables before 2.7.0's last migrations of October 2026:
     * a message holds its parts itself (20261029002625_session_part) and no session
     * says since when it runs (20261029073502_session_time_busy).
     */
    storeBefore() {
      this.store();
      // json() around the subquery: SQLite 3.54 no longer passes its JSON on as such.
      this.alter(`UPDATE session_message SET data=json_set(data,'$.content',
          json((SELECT json_group_array(json(CASE WHEN call_id IS NULL
             THEN json_set(p.data,'$.type',p.type)
             ELSE json_set(p.data,'$.type',p.type,'$.id',call_id) END))
           FROM (SELECT * FROM session_part WHERE message_id=session_message.id
             ORDER BY ordinal) p))) WHERE type='assistant';
        DROP TABLE session_part; DELETE FROM migration; ALTER TABLE session_v2 DROP COLUMN time_busy;`);
    },
    /** As `store()`, but OpenCode 2 has not been at the data of OpenCode 1 yet. */
    storeUnmigrated() {
      writeOpenCodeDatabase(path.join(bin, "migrated.db"), server.sessions.values());
      fs.mkdirSync(path.dirname(database), { recursive: true });
      const db = new DatabaseSync(database);
      db.exec("CREATE TABLE session (id text PRIMARY KEY, directory text NOT NULL)");
      db.close();
      state = null;
      session.status = "stopped";
    },
    /** Every page from the newest on: its messages in reading order. */
    async pages(first) {
      const found = [];
      let page = first ?? (await history.readPage(session, NATIVE));
      for (;;) {
        found.unshift(page.messages);
        if (!page.next) return found;
        page = await history.readPage(session, NATIVE, page.next);
      }
    },
  };
}
