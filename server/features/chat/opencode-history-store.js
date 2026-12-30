// Stored OpenCode sessions, read from the account's database without any OpenCode
// process. Every command of 2.7.0 that reads sessions, `session export` and `session
// list` among them, starts an HTTP server that also runs commands for whoever has its
// password, and that password is in the environment of a process outside every sandbox.
// A session writes this database: nothing in it is trusted before it was checked.
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isBusy } from "../clis/opencode/data-copy.js";
import { dataRoot } from "../clis/opencode/profile.js";
import { object } from "./observability-values.js";
import {
  columnsOf,
  hasColumns,
  isTable,
  locateDatabase,
  openDatabase,
  unchangedDatabase,
} from "./readonly-sqlite.js";

// What tells sessions and their messages apart: without it there is no history.
const REQUIRED = {
  session_v2: ["id", "parent_id", "directory"],
  session_message: ["id", "session_id", "type", "seq", "data"],
  session_part: ["message_id", "ordinal", "type", "call_id", "data"],
};
// What is only shown: a column another OpenCode does not have reads as empty.
const SHOWN = [
  ...["title", "agent", "cost", "tokens_input", "tokens_output", "tokens_reasoning"],
  ...["tokens_cache_read", "tokens_cache_write", "idle_outcome"],
  ...["time_created", "time_updated", "time_busy", "time_idle", "time_archived"],
];
/** Every column read, by table (the qualification of a new release checks them). */
export const COLUMNS = {
  ...REQUIRED,
  session_v2: [...REQUIRED.session_v2, ...SHOWN, "revert"],
};
// Longer values than OpenCode writes are left out: reading holds up everything else.
const MAX_VALUE = 4096;
const MAX_REVERT = 16 * 1024 * 1024;
const MAX_LIST = 1000;
// What a row weighs beside its data.
const ROW_BYTES = 100;
// An OpenCode that was killed, or the lock of data-copy.js, leaves one of the two.
const SIDECARS = { partialWal: true };
const TRIES = 2;
const BUSY_TRIES = 5;
const BUSY_MS = 100;

/** The `code` of a history that cannot be read. */
export const OPENCODE_HISTORY_UNAVAILABLE = "OPENCODE_HISTORY_UNAVAILABLE";

export const databaseFile = (env, home) => path.join(dataRoot(env, home), "opencode.db");

/**
 * Whether messages still hold their parts themselves. A database past that migration
 * without the table keeps them somewhere unknown: replies would show as empty.
 */
const holdsParts = (db) =>
  !(
    isTable(db, "migration") &&
    hasColumns(db, "migration", ["id"]) &&
    db.prepare("SELECT 1 FROM migration WHERE id='20261029002625_session_part'").get()
  );

/** Throws for tables that hold no history AgentPier can tell apart. */
function checkTables(db) {
  for (const [table, columns] of Object.entries(REQUIRED)) {
    const plain = isTable(db, table);
    if (plain === null && table === "session_part" && holdsParts(db)) continue;
    if (!plain || !hasColumns(db, table, columns))
      throw Error("Unknown OpenCode database");
  }
}

function parsedRevert({ revert, revert_bytes: bytes }) {
  // Without it the chat would show what was undone.
  if (bytes > MAX_REVERT) throw Error("The undo of the session is too large");
  return revert ? JSON.parse(revert) : undefined;
}

/** A row of `session_v2` as the server describes the session. */
function sessionInfo(row) {
  return {
    id: row.id,
    parentID: row.parent_id ?? undefined,
    agent: row.agent ?? undefined,
    title: row.title ?? undefined,
    cost: row.cost ?? undefined,
    tokens: {
      input: row.tokens_input ?? undefined,
      output: row.tokens_output ?? undefined,
      reasoning: row.tokens_reasoning ?? undefined,
      cache: {
        read: row.tokens_cache_read ?? undefined,
        write: row.tokens_cache_write ?? undefined,
      },
    },
    outcome: row.idle_outcome ?? undefined,
    time: {
      created: row.time_created ?? 0,
      updated: row.time_updated ?? undefined,
      busy: row.time_busy ?? undefined,
      idle: row.time_idle ?? undefined,
      archived: row.time_archived ?? undefined,
    },
    revert: parsedRevert(row),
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
  const columns = columnsOf(db, "session_v2");
  const selected = [...REQUIRED.session_v2, ...SHOWN].map((column) =>
    columns.has(column)
      ? `CASE WHEN octet_length(${column})<=${MAX_VALUE} THEN ${column} END AS ${column}`
      : `NULL AS ${column}`,
  );
  const sessions = `SELECT ${selected.join(",")} FROM session_v2`;
  const revert = columns.has("revert")
    ? `octet_length(revert) AS revert_bytes,
       CASE WHEN octet_length(revert)<=${MAX_REVERT} THEN revert END AS revert`
    : "NULL AS revert";
  const hasParts = isTable(db, "session_part");
  const parts = hasParts
    ? db.prepare(
        "SELECT type,call_id,data FROM session_part WHERE message_id=? ORDER BY ordinal",
      )
    : { all: () => [] };
  const weight = (columns) =>
    `total(${ROW_BYTES}+${columns.map((name) => `coalesce(octet_length(${name}),0)`).join("+")})`;
  const partBytes = hasParts
    ? `(SELECT ${weight(["type", "call_id", "data"])} FROM session_part
        WHERE message_id IN (SELECT id FROM page))`
    : "0";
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
      if (!row) return undefined;
      const undo = db.prepare(`SELECT ${revert} FROM session_v2 WHERE id=?`).get(id);
      return sessionInfo({ ...row, ...undo });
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
    /** The newest sessions the owner started in `directory`, as `session list` names them. */
    list: (directory) =>
      db
        .prepare(
          `${sessions} WHERE directory=? AND parent_id IS NULL
           ORDER BY time_updated DESC,id DESC LIMIT ?`,
        )
        .all(directory, MAX_LIST)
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
             (SELECT ${weight(["id", "type", "data"])} FROM page) + ${partBytes} AS bytes`,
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
 * Resolves `{ old: true }` for one that OpenCode 2 has not brought up to date yet,
 * `{ busy: true }` for one another process keeps locked, as its copy does (data-copy.js),
 * and throws for one that cannot be read, else `{ value }`.
 */
export async function readStored(env, home, read) {
  const file = databaseFile(env, home);
  // The containment boundary is the XDG data folder, one level above OpenCode's own.
  const root = path.dirname(path.dirname(file));
  for (let attempt = 1, busy = 0; ; attempt++) {
    const location = await locateDatabase(root, file, SIDECARS);
    if (!location) return { value: await read(null) };
    // Waiting for a busy database would hold up everything else.
    let db;
    let result;
    try {
      db = openDatabase(location, { busyTimeout: 0 });
      if (isTable(db, "session_v2") === null) result = { old: true };
      else {
        checkTables(db);
        result = { value: await read(reader(db)) };
      }
    } catch (error) {
      if (!isBusy(error)) throw error;
    } finally {
      db?.close();
    }
    if (!result) {
      if (++busy === BUSY_TRIES) return { busy: true };
      attempt--;
      await delay(BUSY_MS);
      continue;
    }
    if (await unchangedDatabase(root, file, location, SIDECARS)) return result;
    if (attempt === TRIES) throw Error("The OpenCode database keeps changing");
  }
}
