import { serverMessages } from "../../../lib/i18n/de.js";
import { problem } from "../../../lib/storage.js";
import { providerId } from "../../chat/history-files.js";
import { normalizeCodex } from "../../chat/history-parsers.js";
import { readTurnItems } from "./turn-items.js";

const MAX_DEPTH = 4;
const unknownTask = () => problem(serverMessages.chat.taskUnknown, 404);

/**
 * The thread with all its turns. A paginated store lists its turns, and each turn gets
 * its items in small pages (turn-items.js): `thread/read` with `includeTurns` answers
 * with the whole conversation at once, which a session with generated images outgrows.
 * A legacy store has no turn list (409) and is read with `includeTurns`.
 */
export async function readThreadTurns(history, session, id, thread) {
  const turns = [];
  let cursor;
  do {
    let page;
    try {
      page = await history.codexRequest(session, (client) =>
        client.request("thread/turns/list", {
          threadId: id,
          limit: 100,
          itemsView: "notLoaded",
          sortDirection: "desc",
          ...(cursor ? { cursor } : {}),
        }),
      );
    } catch (error) {
      if (error.status !== 409 || cursor) throw error;
      return (
        await history.codexRequest(session, (client) =>
          client.request("thread/read", { threadId: id, includeTurns: true }),
        )
      ).thread;
    }
    for (const turn of page.data || []) {
      const { items } = await readTurnItems(history, session, id, turn.id);
      turns.push({ ...turn, items });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return { ...thread, turns: turns.reverse() };
}

/**
 * A child thread of the session's own thread. The parent chain is walked on the
 * app-server's `parentThreadId` (at most four levels) and must reach `parentId`.
 */
export async function readCodexChild(history, session, parentId, childId) {
  providerId(parentId);
  providerId(childId);
  let child = null;
  let id = childId;
  let reached = false;
  for (let level = 0; level < MAX_DEPTH && !reached; level += 1) {
    const { thread } = await history.codexRequest(session, (client) =>
      client.request("thread/read", { threadId: id, includeTurns: false }),
    );
    if (!thread || thread.id !== id) throw unknownTask();
    child ??= thread;
    if (typeof thread.parentThreadId !== "string") break;
    reached = thread.parentThreadId === parentId;
    id = thread.parentThreadId;
  }
  if (!reached) throw unknownTask();
  if (child.cwd !== session.cwd)
    throw problem(serverMessages.chat.historyProjectMismatch, 409);
  // A running child answers with the steps finished so far.
  return {
    ...normalizeCodex(await readThreadTurns(history, session, childId, child)),
    partialWhileRunning: true,
  };
}
