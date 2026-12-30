// Stored OpenCode sessions, read from the account's database without any OpenCode
// process. Every command of 2.7.0 that reads sessions, `session export` and `session
// list` among them, starts an HTTP server that also runs commands for whoever has its
// password, and that password is in the environment of a process outside every sandbox.
// A session writes this database: nothing in it is trusted before it was checked.
import path from "node:path";
import { isBusy } from "../clis/opencode/data-copy.js";
import { dataRoot } from "../clis/opencode/profile.js";
import { object } from "./observability-values.js";
import {
  hasColumns,
  locateDatabase,
  openDatabase,
  unchangedDatabase,
} from "./readonly-sqlite.js";

const SESSION = [
  ...["id", "parent_id", "directory", "title", "agent", "cost", "revert"],
  ...["tokens_input", "tokens_output", "tokens_reasoning"],
  ...["tokens_cache_read", "tokens_cache_write", "idle_outcome"],
  ...["time_created", "time_updated", "time_busy", "time_idle", "time_archived"],
];
const TABLES = {
  session_v2: SESSION,
  session_message: ["id", "session_id", "type", "seq", "data"],
  session_part: ["message_id", "ordinal", "type", "call_id", "data"],
};
// An OpenCode that was killed, or the lock of data-copy.js, leaves one of the two.
const SIDECARS = { partialWal: true };
const TRIES = 2;

export const databaseFile = (env, home) => path.join(dataRoot(env, home), "opencode.db");

/** A plain table: a view or a virtual table of that name could compute without end. */
const isTable = (db, name) =>
  Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=? AND sql LIKE 'CREATE TABLE%'",
      )
      .get(name),
  );

const parsed = (json) => (json === null ? undefined : JSON.parse(json));

/** A row of `session_v2` as the server describes the session. */
function sessionInfo(row) {
  return {
    id: row.id,
    parentID: row.parent_id ?? undefined,
    agent: row.agent ?? undefined,
    title: row.title ?? undefined,
    cost: row.cost,
    tokens: {
      input: row.tokens_input,
      output: row.tokens_output,
      reasoning: row.tokens_reasoning,
      cache: { read: row.tokens_cache_read, write: row.tokens_cache_write },
    },
    outcome: row.idle_outcome ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      busy: row.time_busy ?? undefined,
      idle: row.time_idle ?? undefined,
      archived: row.time_archived ?? undefined,
    },
    revert: parsed(row.revert),
    location: { directory: row.directory },
  };
}

/** The server's cursor: a page of one continues in the other. */
const encodeCursor = (id) =>
  Buffer.from(JSON.stringify({ id, order: "desc", direction: "next" })).toString(
    "base64url",
  );
function decodeCursor(cursor) {
  try {
    const { id, order, direction } = object(
      JSON.parse(Buffer.from(cursor, "base64url").toString()),
    );
    return typeof id === "string" && order === "desc" && direction === "next" ? id : null;
  } catch {
    return null;
  }
}

/** The sessions of an open database, in the shapes of the server's answers. */
function reader(db) {
  const sessions = `SELECT ${SESSION.join(",")} FROM session_v2`;
  const parts = db.prepare(
    "SELECT type,call_id,data FROM session_part WHERE message_id=? ORDER BY ordinal",
  );
  const message = (row) => {
    const data = object(JSON.parse(row.data));
    const content = parts.all(row.id).map((part) => ({
      type: part.type,
      ...(part.call_id !== null && { id: part.call_id }),
      ...object(JSON.parse(part.data)),
    }));
    return { ...data, id: row.id, type: row.type, ...(content.length && { content }) };
  };
  return {
    session(id) {
      const row = db.prepare(`${sessions} WHERE id=?`).get(id);
      return row && sessionInfo(row);
    },
    /** The subagents' sessions, the one changed last first. */
    children: (id, limit) =>
      db
        .prepare(
          `${sessions} WHERE parent_id=?
           ORDER BY time_updated DESC,id DESC LIMIT ?`,
        )
        .all(id, limit)
        .map(sessionInfo),
    /** The sessions the owner started in `directory`, as `session list` names them. */
    list: (directory) =>
      db
        .prepare(
          `${sessions} WHERE directory=? AND parent_id IS NULL
           ORDER BY time_updated DESC,id DESC`,
        )
        .all(directory)
        .map(sessionInfo),
    hasMessage: (id, messageId) =>
      Boolean(
        db
          .prepare("SELECT 1 FROM session_message WHERE session_id=? AND id=?")
          .get(id, messageId),
      ),
    /**
     * `{ data, cursor }` of up to `limit` messages before `cursor`, newest first; null
     * for a cursor that is none and `tooLarge` above `maxBytes`. A cursor whose message
     * is gone leads to an empty page, as on the server.
     */
    messages(id, { cursor, limit, maxBytes }) {
      const anchor = cursor ? decodeCursor(cursor) : null;
      if (cursor && !anchor) return null;
      const before = `session_id=?1 AND (?2 IS NULL OR seq <
        (SELECT seq FROM session_message WHERE session_id=?1 AND id=?2))
        ORDER BY seq DESC LIMIT ?3`;
      const page = `SELECT id,type,data FROM session_message WHERE ${before}`;
      const { bytes } = db
        .prepare(
          `WITH page AS (${page}) SELECT
             (SELECT total(octet_length(data)) FROM page) +
             (SELECT total(octet_length(data)) FROM session_part
              WHERE message_id IN (SELECT id FROM page)) AS bytes`,
        )
        .get(id, anchor, limit);
      if (bytes > maxBytes) return { tooLarge: true };
      const rows = db.prepare(page).all(id, anchor, limit);
      return {
        data: rows.map(message),
        cursor: rows.length ? { next: encodeCursor(rows.at(-1).id) } : {},
      };
    },
  };
}

/**
 * What `read(reader)` gives on the database of `env`; `read(null)` without one.
 * Resolves `{ old: true }` for one that OpenCode 2 has not brought up to date yet, also
 * while that or its copy (data-copy.js) has it locked, and throws for one that cannot be
 * read, else `{ value }`.
 */
export async function readStored(env, home, read) {
  const file = databaseFile(env, home);
  // The containment boundary is the XDG data folder, one level above OpenCode's own.
  const root = path.dirname(path.dirname(file));
  for (let attempt = 1; ; attempt++) {
    const location = await locateDatabase(root, file, SIDECARS);
    if (!location) return { value: await read(null) };
    // Waiting for a busy database would hold up everything else.
    let db;
    let result;
    try {
      db = openDatabase(location, { busyTimeout: 0 });
      if (!isTable(db, "session_v2")) result = { old: true };
      else {
        for (const [table, columns] of Object.entries(TABLES))
          if (!isTable(db, table) || !hasColumns(db, table, columns))
            throw Error("Unknown OpenCode database");
        result = { value: await read(reader(db)) };
      }
    } catch (error) {
      if (!isBusy(error)) throw error;
      return { old: true };
    } finally {
      db?.close();
    }
    if (await unchangedDatabase(root, file, location, SIDECARS)) return result;
    if (attempt === TRIES) throw Error("The OpenCode database keeps changing");
  }
}
