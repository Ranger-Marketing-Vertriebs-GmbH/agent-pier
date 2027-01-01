import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { privateDirectory } from "../../lib/storage.js";

// Each for the tasks and the answers of a session.
const MAX_STOPS = 100;
const SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;
const valid = (id) => typeof id === "string" && SESSION_ID.test(id);

/** A saved mark as it is used: only the fields a mark has. */
function mark(value) {
  if (typeof value?.id !== "string") return null;
  const replies = (Array.isArray(value.replies) ? value.replies : [])
    .filter((reply) => typeof reply?.id === "string" && typeof reply.text === "string")
    .map(({ id, text }) => ({ id, text }));
  return {
    id: value.id,
    kind: value.kind,
    at: Number.isFinite(value.at) ? value.at : 0,
    ...(typeof value.run === "string" ? { run: value.run } : {}),
    ...(value.ended === true ? { ended: true } : {}),
    ...(Number.isFinite(value.since) ? { since: value.since } : {}),
    ...(typeof value.after === "string" ? { after: value.after } : {}),
    ...(replies.length ? { replies } : {}),
  };
}

const isAnswer = (stop) => stop.kind === "answer";
/** The newest marks, of tasks and of answers alike. */
function newest(stops) {
  const kept = new Set([
    ...stops.filter(isAnswer).slice(-MAX_STOPS),
    ...stops.filter((stop) => !isAnswer(stop)).slice(-MAX_STOPS),
  ]);
  return stops.filter((stop) => kept.has(stop));
}

/**
 * Marks of tasks per session, kept in `<dataDir>/task-stops/<session id>.json` so a
 * restart still shows them: `{ id, kind, at, run? }` for a task the owner stopped
 * (`run`: the run it stopped, where the CLI names one) and `{ id, kind, at, ended }`
 * for a task a stop found already ended although the chat still listed it running.
 * An answer the owner stopped (`kind: "answer"`, answer-control.js) is `{ id, kind, at,
 * run, since, after?, replies? }`: its turn, when the stop began, the newest chat row
 * then, and the reply text where the CLI's own history drops it.
 * Not in the session's native-sessions folder: a sandboxed CLI may write there and
 * could otherwise forge or erase stops of its own tasks.
 */
export class TaskStopStore {
  constructor({ dataDir }) {
    this.directory = path.join(dataDir, "task-stops");
    this.cache = new Map();
  }
  file(sessionId) {
    return path.join(this.directory, `${sessionId}.json`);
  }
  load(sessionId) {
    if (!valid(sessionId)) return [];
    if (!this.cache.has(sessionId)) {
      let stops = [];
      try {
        const saved = JSON.parse(fs.readFileSync(this.file(sessionId), "utf8"));
        if (saved?.version === 1 && Array.isArray(saved.stops))
          stops = newest(saved.stops.map(mark).filter(Boolean));
      } catch {
        /* No file, or an unreadable one, is no stop. */
      }
      this.cache.set(sessionId, stops);
    }
    return this.cache.get(sessionId);
  }
  has(session, id) {
    return this.get(session, id) !== null;
  }
  /** The mark of task `id`, or null. */
  get(session, id) {
    return this.load(session.id).find((stop) => stop.id === id) ?? null;
  }
  /** The answers of a session the owner stopped, oldest first. */
  answers(session) {
    return this.load(session.id).filter(isAnswer);
  }
  record(session, value) {
    if (!valid(session.id)) throw new Error("Invalid session id");
    const stops = this.load(session.id).filter((stop) => stop.id !== value.id);
    this.save(session.id, newest([...stops, mark(value)]));
  }
  /** The task runs again: its mark goes. */
  remove(session, id) {
    const stops = this.load(session.id);
    if (!stops.some((stop) => stop.id === id)) return;
    this.save(
      session.id,
      stops.filter((stop) => stop.id !== id),
    );
  }
  save(sessionId, stops) {
    this.cache.set(sessionId, stops);
    const file = this.file(sessionId);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      privateDirectory(this.directory);
      fs.writeFileSync(temporary, JSON.stringify({ version: 1, stops }) + "\n", {
        mode: 0o600,
      });
      fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  forget(sessionId) {
    if (!valid(sessionId)) return;
    this.cache.delete(sessionId);
    fs.rmSync(this.file(sessionId), { force: true });
  }
}
