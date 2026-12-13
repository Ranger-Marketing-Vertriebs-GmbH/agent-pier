// A Codex turn's items, read in small pages. Codex keeps generated images inline in its
// history items (megabytes each), so one answer with all items of a turn, let alone of
// several turns, can exceed what the history client accepts (see history-client.js).

// Items per request: eight generated images stay well below the client's 64 MiB.
const ITEMS = 8;

/** The item as the chat needs it: the chat shows no generated image, so its data goes. */
const light = (item) =>
  item?.type === "imageGeneration" && item.result ? { ...item, result: "" } : item;

const weightOf = (item) =>
  Object.values(item || {}).reduce(
    (size, value) => size + (typeof value === "string" ? value.length : 0),
    0,
  );

/**
 * Items of turn `turnId` in chronological order, read from the turn's end (or from
 * `cursor`) towards its start: `{ items, weight, next }`. Reading stops once the items
 * carry `budget` characters of text; `next` then continues with the older ones.
 */
export async function readTurnItems(
  history,
  session,
  threadId,
  turnId,
  { cursor = null, budget = Infinity } = {},
) {
  const entries = [];
  let weight = 0;
  do {
    const page = await history.codexRequest(session, (client) =>
      client.request("thread/items/list", {
        threadId,
        turnId,
        limit: ITEMS,
        sortDirection: "desc",
        ...(cursor ? { cursor } : {}),
      }),
    );
    const data = (page.data || []).map((entry) => light(entry.item)).filter(Boolean);
    entries.push(...data);
    weight += data.reduce((sum, item) => sum + weightOf(item), 0);
    cursor = data.length ? page.nextCursor || null : null;
  } while (cursor && weight < budget);
  return { items: entries.reverse(), weight, next: cursor };
}
