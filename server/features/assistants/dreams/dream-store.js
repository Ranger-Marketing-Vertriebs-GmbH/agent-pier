/*
 * What the nightly dreams (agent-dreams.js) keep per agent, in dreaming.sqlite beside
 * the owner's switch (DreamingSettings#db): the cursor (the newest chat message the last
 * applied night read), for an agent with day notes the same for those, the night it
 * last dreamed, and its diary of structured entries. The browser renders the entries in
 * the reader's language; only the model's summary keeps its own. The tables are named
 * after the runtime whose agents had them first; they hold every agent's.
 */
import { createHash } from "node:crypto";

// The memory view shows the diary as `DREAMS.md`, the file OpenClaw kept its own in.
export const diaryName = "DREAMS.md";

// The diary keeps its newest entries within this many bytes of entry text; what an
// older entry took is counted in `pruned_bytes`, so the size stays the whole diary's.
export const diaryLimit = 262144;

const bytes = (text) => Buffer.byteLength(text);

export class DreamStore {
  constructor(db) {
    this.db = db;
    db.exec(
      "CREATE TABLE IF NOT EXISTS hermes_dream_agents(assistant_id TEXT PRIMARY KEY, applied_until INTEGER, night TEXT);" +
        "CREATE TABLE IF NOT EXISTS hermes_dream_diary(id INTEGER PRIMARY KEY, assistant_id TEXT, at TEXT, body TEXT);" +
        "CREATE INDEX IF NOT EXISTS hermes_dream_diary_agent ON hermes_dream_diary(assistant_id, id);" +
        "CREATE TABLE IF NOT EXISTS hermes_dream_meta(assistant_id TEXT PRIMARY KEY, pruned_bytes INTEGER);" +
        "CREATE TABLE IF NOT EXISTS dream_note_cursors(assistant_id TEXT PRIMARY KEY, applied_until INTEGER);",
    );
  }
  row(id) {
    return this.db
      .prepare(
        "SELECT applied_until, night FROM hermes_dream_agents WHERE assistant_id=?",
      )
      .get(id);
  }
  /** The `at` of the newest message the last applied night read, or null. */
  cursor(id) {
    return this.row(id)?.applied_until ?? null;
  }
  /** The local date of the last night the agent dreamed (or began to), or null. */
  night(id) {
    return this.row(id)?.night ?? null;
  }
  markNight(id, night) {
    this.db
      .prepare(
        "INSERT INTO hermes_dream_agents(assistant_id, night) VALUES (?,?) ON CONFLICT(assistant_id) DO UPDATE SET night=excluded.night",
      )
      .run(id, night);
  }
  applied(id, until) {
    this.db
      .prepare(
        "INSERT INTO hermes_dream_agents(assistant_id, applied_until) VALUES (?,?) ON CONFLICT(assistant_id) DO UPDATE SET applied_until=excluded.applied_until",
      )
      .run(id, until);
  }
  /** The change time of the newest day note the last applied night read, or null. */
  noteCursor(id) {
    return (
      this.db
        .prepare("SELECT applied_until FROM dream_note_cursors WHERE assistant_id=?")
        .get(id)?.applied_until ?? null
    );
  }
  notesApplied(id, until) {
    this.db
      .prepare(
        "INSERT INTO dream_note_cursors VALUES (?,?) ON CONFLICT(assistant_id) DO UPDATE SET applied_until=excluded.applied_until",
      )
      .run(id, until);
  }
  /** Appends a diary entry, then drops the oldest beyond diaryLimit (never the newest). */
  append(id, entry) {
    this.transaction(() => {
      this.db
        .prepare("INSERT INTO hermes_dream_diary(assistant_id, at, body) VALUES (?,?,?)")
        .run(id, entry.at, JSON.stringify(entry));
      let kept = 0;
      let pruned = 0;
      const rows = this.db
        .prepare(
          "SELECT id, body FROM hermes_dream_diary WHERE assistant_id=? ORDER BY id DESC",
        )
        .all(id);
      for (const [i, row] of rows.entries()) {
        const size = bytes(row.body);
        if (i === 0 || kept + size <= diaryLimit) {
          kept += size;
          continue;
        }
        this.db.prepare("DELETE FROM hermes_dream_diary WHERE id=?").run(row.id);
        pruned += size;
      }
      if (pruned)
        this.db
          .prepare(
            "INSERT INTO hermes_dream_meta VALUES (?,?) ON CONFLICT(assistant_id) DO UPDATE SET pruned_bytes=pruned_bytes+excluded.pruned_bytes",
          )
          .run(id, pruned);
    });
  }
  /**
   * The agent's diary: `{ entries (newest first), size (bytes of every entry ever
   * kept, cut ones included), truncated, modifiedAt (the newest entry's at) }`.
   */
  diary(id) {
    const rows = this.db
      .prepare(
        "SELECT body FROM hermes_dream_diary WHERE assistant_id=? ORDER BY id DESC",
      )
      .all(id);
    const pruned =
      this.db
        .prepare("SELECT pruned_bytes FROM hermes_dream_meta WHERE assistant_id=?")
        .get(id)?.pruned_bytes ?? 0;
    const entries = rows.map((row) => JSON.parse(row.body));
    return {
      entries,
      size: rows.reduce((sum, row) => sum + bytes(row.body), pruned),
      truncated: pruned > 0,
      modifiedAt: entries[0]?.at ?? null,
    };
  }
  /** Forgets every agent not in `knownIds` (deleted agents, ended members). */
  prune(knownIds) {
    const known = new Set(knownIds);
    this.transaction(() => {
      for (const table of [
        "hermes_dream_agents",
        "hermes_dream_diary",
        "hermes_dream_meta",
        "dream_note_cursors",
      ])
        for (const { assistant_id: id } of this.db
          .prepare(`SELECT DISTINCT assistant_id FROM ${table}`)
          .all())
          if (!known.has(id))
            this.db.prepare(`DELETE FROM ${table} WHERE assistant_id=?`).run(id);
    });
  }
  transaction(fn) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

/**
 * Agent `id`'s diary as the memory view lists it, or null without one. `file` is the
 * diary OpenClaw wrote for the agent itself (`{ size, modifiedAt }` of its DREAMS.md),
 * null without one: both are one item.
 */
export function diaryListing(store, id, file = null) {
  const diary = store?.diary(id);
  if (!diary?.entries.length) return file && { ...file, name: diaryName, diary: true };
  return {
    name: diaryName,
    diary: true,
    size: diary.size + (file?.size ?? 0),
    modifiedAt:
      file && file.modifiedAt > diary.modifiedAt ? file.modifiedAt : diary.modifiedAt,
  };
}

/**
 * Agent `id`'s diary as the memory view reads it: read-only entries (newest first),
 * hashed over them; `truncated` and the whole size once older entries were cut. `file`
 * is OpenClaw's own diary as a read note: its text stands in `content`, older than every
 * entry. Null without an entry, whatever `file` holds.
 */
export function diaryNote(store, id, file = null) {
  const diary = store?.diary(id);
  if (!diary?.entries.length) return null;
  const content = file?.content ?? "";
  const truncated = diary.truncated || file?.truncated === true;
  return {
    name: diaryName,
    content,
    entries: diary.entries,
    missing: false,
    readOnly: true,
    hash: createHash("sha256")
      .update(JSON.stringify(diary.entries))
      .update(content)
      .digest("hex"),
    ...(truncated
      ? { truncated: true, size: diary.size + (file?.size ?? Buffer.byteLength(content)) }
      : {}),
  };
}
