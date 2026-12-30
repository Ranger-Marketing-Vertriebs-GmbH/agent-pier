// The history of an OpenCode session: over its own server while that runs, else from the
// stored data (opencode-history-store.js). The session can influence what either answers,
// so nothing in it names a place to read from, and shapes and sizes are checked before
// anything else sees them.
import { createHash } from "node:crypto";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { openCodeClient } from "../clis/opencode/server-client.js";
import { SESSION_ID } from "../clis/opencode/server-state.js";
import { splitPage } from "./history-page-split.js";
import { list, object } from "./observability-values.js";
import { endsRefused } from "./opencode-error-message.js";
import { databaseFile, OPENCODE_HISTORY_UNAVAILABLE } from "./opencode-history-store.js";
import { observeOpenCode } from "./opencode-observability.js";
import { openCodeRevert } from "./opencode-revert.js";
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

/** The server gave no usable answer; the stored data can still tell. */
class ServerUnusable extends Error {}

const hasId = (value, shape) => {
  const { id } = object(value);
  return typeof id === "string" && shape.test(id);
};
const isTime = (time) => Number.isFinite(object(time).created);

/** The session `id` as the server describes it, or null. */
function sessionInfo(value, id) {
  const info = object(value);
  if (info.id !== id || !isTime(info.time)) return null;
  return typeof object(info.location).directory === "string" ? info : null;
}
const isMessage = (value) =>
  hasId(value, MESSAGE_ID) && typeof value.type === "string" && isTime(value.time);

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

/**
 * Where a session is read: its server behind `state`, within one time limit. `cursor`
 * and `tooLarge` of `messages` are those of the stored data, `active` the sessions that
 * run now.
 */
function serverSource(state) {
  const client = openCodeClient(state);
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  /** `refused` maps an HTTP status to what the read gives then. */
  const get = async (route, refused = {}) => {
    try {
      return await client.get(route, { signal, maxBytes: MAX_PAGE_BYTES });
    } catch (error) {
      if (error.tooLarge) return { tooLarge: true };
      if (Object.hasOwn(refused, error.status)) return refused[error.status];
      throw new ServerUnusable();
    }
  };
  const at = (id) => `/api/session/${id}`;
  return {
    session: async (id) => (await get(at(id), { 404: null }))?.data,
    messages: (id, { cursor, limit }) =>
      get(
        `${at(id)}/message?${new URLSearchParams({ limit, ...(cursor && { cursor }) })}`,
        cursor ? { 400: null } : {},
      ),
    hasMessage: async (id, messageId) =>
      Boolean(await get(`${at(id)}/message/${messageId}`, { 404: null })),
    children: async (id, limit) =>
      (await get(`/api/session?${new URLSearchParams({ parentID: id, limit })}`)).data,
    active: async () => Object.keys(object((await get("/api/session/active")).data)),
  };
}

/** What nobody runs, in the same shape; `reader` is null without a database. */
const storedSource = (reader) => ({
  session: (id) => reader?.session(id),
  messages: (id, page) => reader.messages(id, { ...page, maxBytes: MAX_PAGE_BYTES }),
  hasMessage: (id, messageId) => reader.hasMessage(id, messageId),
  children: (id, limit) => reader.children(id, limit),
  active: () => [],
});

const ownProject = (session, info) => {
  if (info.location.directory !== session.cwd)
    throw problem(serverMessages.chat.historyProjectMismatch, 409);
};

async function readInfo(source, id) {
  const data = await source.session(id);
  if (!data) throw pending();
  const info = sessionInfo(data, id);
  if (!info) throw new ServerUnusable();
  return info;
}

/** Up to `limit` messages before `cursor`, newest first, and the cursor behind them. */
async function readMessages(source, id, cursor, limit) {
  const answer = await source.messages(id, { cursor, limit });
  if (!answer) throw mismatch();
  if (answer.tooLarge) {
    const smaller = SMALLER_PAGES.find((size) => size < limit);
    if (!smaller) throw tooLarge();
    return readMessages(source, id, cursor, smaller);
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
async function readBatch(source, info, { cursor = null, limit = PAGE_MESSAGES } = {}) {
  let undone = cursor ? null : openCodeRevert(info.revert)?.messageID;
  let next = cursor;
  const found = [];
  for (let requests = 0; requests < MAX_REQUESTS; requests++) {
    const size = undone ? MAX_PAGE_MESSAGES : found.length ? 1 : limit;
    const page = await readMessages(source, info.id, next, size);
    next = page.next;
    let { messages } = page;
    if (undone) {
      const at = messages.findIndex((message) => object(message).id === undone);
      messages = at < 0 ? [] : messages.slice(at + 1);
      if (at >= 0) undone = null;
    }
    found.push(...messages.filter(isMessage));
    // Which replies the undo took back cannot be told.
    if (!next && undone)
      throw Object.assign(mismatch(), { code: OPENCODE_HISTORY_UNAVAILABLE });
    if (!next || (!undone && found.length && !endsRefused(found.at(-1))))
      return { messages: found.reverse(), next };
  }
  throw tooLarge();
}

/** The session's subagents and which sessions run now; null when that is unknown. */
async function readSubagents(source, id) {
  try {
    const [children, active] = await Promise.all([
      source.children(id, MAX_CHILDREN + 1),
      source.active(),
    ]);
    const infos = list(children).filter(
      (child) =>
        hasId(child, SESSION_ID) && child.parentID === id && sessionInfo(child, child.id),
    );
    return {
      children: infos.slice(0, MAX_CHILDREN),
      moreChildren: infos.length > MAX_CHILDREN,
      active: new Set(active),
    };
  } catch {
    return null;
  }
}

/** What `read(source, own)` gives over the session's server (`own`), else as stored. */
async function fromSource(history, session, read) {
  const state = history.serverState?.(session.id);
  if (state)
    try {
      return await read(serverSource(state), true);
    } catch (error) {
      if (!(error instanceof ServerUnusable)) throw error;
    }
  return history.openCodeStored(session, (reader) => read(storedSource(reader), false));
}

async function readPage(source, own, { history, session, id, before }) {
  const info = await readInfo(source, id);
  ownProject(session, info);
  const scope = scopeOf(session, info);
  if (before && before.scope !== scope) throw mismatch();
  const { messages, next } = await readBatch(source, info, { cursor: before?.cursor });
  // The end, or a cursor whose message was removed: OpenCode answers both alike.
  if (before && !messages.length && !(await source.hasMessage(id, before.id)))
    throw mismatch();
  const { messages: rows, tasks } = normalizeOpenCode({ messages });
  const page = splitPage(
    rows,
    next && { opencode: { scope, cursor: next, id: messages[0].id } },
  );
  if (before) return { ...page, tasks: [], observability: {} };
  // After the messages: a subagent they name has started by then.
  const subagents = await readSubagents(source, id);
  const database = databaseFile(history.environment(session), history.home);
  return {
    ...page,
    tasks,
    observability: observeOpenCode({ info, messages, ...subagents }),
    // OpenCode writes through its WAL first. Nobody changes a session without a server,
    // so watching the account's database would only show other sessions' changes.
    sources: own ? [database, `${database}-wal`] : [],
  };
}

/**
 * A page, newest first: `state.opencode` continues an earlier one, also from the
 * other source. Null for rows the caller still holds (`state` of splitPage).
 */
export async function readOpenCodePage(history, session, id, state) {
  const before = state?.opencode;
  if (state && !before) return null;
  return fromSource(history, session, (source, own) =>
    readPage(source, own, { history, session, id, before }),
  );
}

/** The newest messages of `childId`, a subagent that `parentId` started. */
export async function readOpenCodeSubagent(history, session, { parentId, childId }) {
  return fromSource(history, session, async (source) => {
    const info = await readInfo(source, childId);
    if (info.parentID !== parentId) throw problem(serverMessages.chat.taskUnknown, 404);
    return normalizeOpenCode(await readBatch(source, info, { limit: MAX_PAGE_MESSAGES }));
  });
}

/** The sessions of the session's project that the owner started, newest first. */
export const listOpenCodeSessions = (history, session) =>
  history.openCodeStored(session, (reader) => reader?.list(session.cwd) ?? []);
