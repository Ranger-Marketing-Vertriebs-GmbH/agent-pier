/**
 * A fake Codex turn store for history tests. `turns` (newest first, each
 * `{ id, status?, error?, items }`, or a function returning them) answers the app-server's
 * `thread/turns/list` and `thread/items/list` the way a paginated store does; any other
 * method gets `undefined`, so the test's own fake can answer `thread/read` and the rest.
 * `calls` records every answered request as `{ method, params }`.
 */
export function codexTurnStore(turns) {
  const current = () => (typeof turns === "function" ? turns() : turns);
  const calls = [];
  const slice = (list, params) => {
    const start = params.cursor ? Number(params.cursor) : 0;
    const end = start + params.limit;
    return {
      rows: list.slice(start, end),
      nextCursor: end < list.length ? String(end) : null,
    };
  };
  const handler = async (method, params = {}) => {
    if (method === "thread/turns/list") {
      calls.push({ method, params });
      const { rows, nextCursor } = slice(current(), params);
      const data =
        params.itemsView === "notLoaded"
          ? rows.map(({ items: _items, ...turn }) => turn)
          : rows;
      return { data, nextCursor };
    }
    if (method === "thread/items/list") {
      calls.push({ method, params });
      const turn = current().find((candidate) => candidate.id === params.turnId);
      const { rows, nextCursor } = slice(turn ? [...turn.items].reverse() : [], params);
      return {
        data: rows.map((item) => ({ turnId: params.turnId, item })),
        nextCursor,
      };
    }
    return undefined;
  };
  handler.calls = calls;
  return handler;
}
