// The history of an OpenCode session: from the session's private server while that
// runs, else from what `opencode session export` printed. The session can influence
// both, so nothing they answer names a place to read from, and shapes and sizes are
// checked before anything else sees them.
import { createHash } from "node:crypto";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { dataRoot } from "../clis/opencode/profile.js";
import { openCodeClient } from "../clis/opencode/server-client.js";
import { SESSION_ID } from "../clis/opencode/server-state.js";
import { splitPage } from "./history-page-split.js";
import { list, object } from "./observability-values.js";
import { endsRefused } from "./opencode-error-message.js";
import { observeOpenCode } from "./opencode-observability.js";
import { activeOpenCodeExport, openCodeRevert } from "./opencode-revert.js";
import { normalizeOpenCode } from "./opencode-rows.js";

const PAGE_MESSAGES = 50;
// The most the server hands out at once.
const MAX_PAGE_MESSAGES = 200;
const MAX_PAGE_BYTES = 16 * 1024 * 1024;
// Attached files come inline: a page that is too large is read in smaller steps.
const SMALLER_PAGES = [10, 1];
const MAX_REQUESTS = 60;
const MAX_CHILDREN = 512;
const READ_TIMEOUT_MS = 8000;
const MAX_CURSOR = 2048;
const MESSAGE_ID = /^msg_[A-Za-z0-9_-]{1,115}$/;

const mismatch = () => problem(serverMessages.chat.sessionHistoryMismatch, 409);
const pending = () => problem(serverMessages.chat.sessionHistoryPending, 404);
const tooLarge = () => problem(serverMessages.chat.historyTooLarge, 413);

/** The server gave no usable answer; the export can still tell. */
class ServerUnusable extends Error {}

const hasId = (value, shape) => {
  const { id } = object(value);
  return typeof id === "string" && shape.test(id);
};
const isTime = (time) => Number.isFinite(object(time).created);

/** The session `id` as the server or the export describes it, or null. */
function sessionInfo(value, id) {
  const info = object(value);
  if (info.id !== id || !isTime(info.time)) return null;
  return typeof object(info.location).directory === "string" ? info : null;
}
const isMessage = (value) =>
  hasId(value, MESSAGE_ID) && typeof value.type === "string" && isTime(value.time);

/** An export with only the messages the chat can read; throws for another session. */
export function openCodeExport(value, id) {
  const info = sessionInfo(object(value).info, id);
  if (!info || !Array.isArray(value.messages)) throw mismatch();
  return { info, messages: value.messages.filter(isMessage) };
}

/** What a cursor belongs to: a reverted, changed or foreign session ends it. */
function scopeOf(session, info) {
  const revert = openCodeRevert(info.revert);
  const parts = [
    session.id,
    session.accountId,
    session.cwd,
    info.id,
    info.time.created,
    revert?.messageID,
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** GET calls to the session's server, all within one time limit; null without one. */
function serverReader(history, session) {
  const state = history.serverState?.(session.id);
  if (!state) return null;
  const client = openCodeClient(state);
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  /** `refused` maps an HTTP status to the problem it means here. */
  return async (route, refused = {}) => {
    try {
      return await client.get(route, { signal, maxBytes: MAX_PAGE_BYTES });
    } catch (error) {
      if (error.tooLarge) throw tooLarge();
      throw refused[error.status]?.() ?? new ServerUnusable();
    }
  };
}

const ownProject = (session, info) => {
  if (info.location.directory !== session.cwd)
    throw problem(serverMessages.chat.historyProjectMismatch, 409);
};

async function readInfo(get, id) {
  const { data } = await get(`/api/session/${id}`, { 404: pending });
  const info = sessionInfo(data, id);
  if (!info) throw new ServerUnusable();
  return info;
}

/** Up to `limit` messages before `cursor`, newest first, and the cursor behind them. */
async function readMessages(get, id, cursor, limit) {
  const query = new URLSearchParams({ limit, ...(cursor && { cursor }) });
  const refused = { 400: mismatch, 404: pending };
  let answer;
  try {
    answer = await get(`/api/session/${id}/message?${query}`, cursor ? refused : {});
  } catch (error) {
    const smaller = SMALLER_PAGES.find((size) => size < limit);
    if (error.status !== 413 || !smaller) throw error;
    return readMessages(get, id, cursor, smaller);
  }
  const { data } = answer;
  if (!Array.isArray(data) || data.length > limit) throw new ServerUnusable();
  const next = data.length === limit ? answer.cursor?.next : null;
  if (next && (typeof next !== "string" || next.length > MAX_CURSOR))
    throw new ServerUnusable();
  return { messages: data, next: next || null };
}

/**
 * One page of the session's messages, oldest first, from `cursor` or from the newest
 * message that is not undone. It never starts with the end of a refused turn: whether
 * that needs a row of its own shows in the message before it.
 */
async function readBatch(get, info, { cursor = null, limit = PAGE_MESSAGES } = {}) {
  let undone = cursor ? null : openCodeRevert(info.revert)?.messageID;
  let next = cursor;
  const found = [];
  for (let requests = 0; requests < MAX_REQUESTS; requests++) {
    const size = undone ? MAX_PAGE_MESSAGES : found.length ? 1 : limit;
    const page = await readMessages(get, info.id, next, size);
    next = page.next;
    let { messages } = page;
    if (undone) {
      const at = messages.findIndex((message) => object(message).id === undone);
      messages = at < 0 ? [] : messages.slice(at + 1);
      if (at >= 0) undone = null;
    }
    found.push(...messages.filter(isMessage));
    if (!next && undone) throw mismatch();
    if (!next || (!undone && found.length && !endsRefused(found.at(-1))))
      return { messages: found.reverse(), next };
  }
  throw tooLarge();
}

/** The session's subagents and which sessions run now; null when that is unknown. */
async function readSubagents(get, id) {
  try {
    const [children, active] = await Promise.all([
      get(
        `/api/session?${new URLSearchParams({ parentID: id, limit: MAX_CHILDREN + 1 })}`,
      ),
      get("/api/session/active"),
    ]);
    const infos = list(children.data).filter(
      (child) =>
        hasId(child, SESSION_ID) && child.parentID === id && sessionInfo(child, child.id),
    );
    return {
      children: infos.slice(0, MAX_CHILDREN),
      moreChildren: infos.length > MAX_CHILDREN,
      active: new Set(Object.keys(object(active.data))),
    };
  } catch {
    return null;
  }
}

async function serverPage(get, history, session, id, before) {
  const info = await readInfo(get, id);
  ownProject(session, info);
  const scope = scopeOf(session, info);
  if (before && before.scope !== scope) throw mismatch();
  const { messages, next } = await readBatch(get, info, { cursor: before?.cursor });
  if (before && !messages.length)
    // The end, or a cursor whose message was removed: OpenCode answers both alike.
    await get(`/api/session/${id}/message/${before.id}`, { 404: mismatch });
  const { messages: rows, tasks } = normalizeOpenCode({ messages });
  const page = splitPage(
    rows,
    next && { opencode: { scope, cursor: next, id: messages[0].id } },
  );
  if (before) return { ...page, tasks: [], observability: {} };
  // After the messages: a subagent they name has started by then.
  const subagents = await readSubagents(get, id);
  const database = path.join(
    dataRoot(history.environment(session), history.home),
    "opencode.db",
  );
  return {
    ...page,
    tasks,
    observability: observeOpenCode({ info, messages, ...subagents }),
    // OpenCode writes through its WAL first; reading over the server touches neither.
    sources: [database, `${database}-wal`],
  };
}

/**
 * A page over the session's server, or null when the caller reads the whole export
 * instead: for a first page without a server, and for the pages after such a one.
 * `state.opencode` continues a page of the server, from the export if it is gone.
 */
export async function readOpenCodePage(history, session, id, state, readExport) {
  const before = state?.opencode;
  if (state && !before) return null;
  const get = serverReader(history, session);
  if (get)
    try {
      return await serverPage(get, history, session, id, before);
    } catch (error) {
      if (!(error instanceof ServerUnusable)) throw error;
    }
  if (!before) return null;
  const exported = await readExport();
  ownProject(session, exported.info);
  const { messages } = activeOpenCodeExport(exported);
  const end = messages.findIndex((message) => message.id === before.id);
  if (end < 0 || scopeOf(session, exported.info) !== before.scope) throw mismatch();
  const older = normalizeOpenCode({ messages: messages.slice(0, end) });
  return { ...splitPage(older.messages, null), tasks: [], observability: {} };
}

/** The newest messages of `childId`, a subagent that `parentId` started. */
export async function readOpenCodeSubagent(history, session, ids, readExport) {
  const { parentId, childId } = ids;
  const own = (info) => {
    if (info.parentID !== parentId) throw problem(serverMessages.chat.taskUnknown, 404);
  };
  const get = serverReader(history, session);
  if (get)
    try {
      const info = await readInfo(get, childId);
      own(info);
      return normalizeOpenCode(await readBatch(get, info, { limit: MAX_PAGE_MESSAGES }));
    } catch (error) {
      if (!(error instanceof ServerUnusable)) throw error;
    }
  const exported = await readExport();
  own(exported.info);
  return normalizeOpenCode(activeOpenCodeExport(exported));
}
