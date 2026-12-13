import test from "node:test";
import assert from "node:assert/strict";
import { readPage } from "../../server/features/clis/codex/history.js";

// A Codex session that generates images keeps each one inline in its history items
// (up to 4 MB). Ten such turns in one `thread/turns/list` answer reached 152 MB, more
// than the history client accepts, and the chat then stayed on its saved state.
const session = { cwd: "/project", accountId: "fixture" };
function fixture(turns) {
  const calls = [];
  const client = {
    request: async (method, params) => {
      if (method === "thread/read") return { thread: { id: "thread", cwd: "/project" } };
      calls.push(params);
      const start = params.cursor ? Number(params.cursor) : 0;
      const end = start + params.limit;
      return {
        data: turns.slice(start, end),
        nextCursor: end < turns.length ? String(end) : null,
      };
    },
  };
  return { calls, history: { codexRequest: (_session, operation) => operation(client) } };
}
const turn = (index, extra = []) => ({
  id: `turn-${index}`,
  status: "completed",
  items: [
    { id: `answer-${index}`, type: "agentMessage", text: `answer ${index}` },
    ...extra,
  ],
});
const image = (index) => ({
  id: `image-${index}`,
  type: "imageGeneration",
  result: "A".repeat(6 * 1024 * 1024),
});
const answers = (page) =>
  page.messages.filter((message) => /^answer-/.test(message.id)).map((m) => m.text);

test("a Codex page asks for one turn at a time and holds ten light turns", async () => {
  // Newest first, as the app-server lists them.
  const x = fixture(Array.from({ length: 12 }, (_, index) => turn(index)));
  const page = await readPage(x.history, session, "thread");
  assert.equal(x.calls.length, 10);
  assert.ok(x.calls.every((call) => call.limit === 1 && call.itemsView === "full"));
  assert.deepEqual(answers(page), [
    ...Array.from({ length: 10 }, (_, index) => `answer ${9 - index}`),
  ]);
  assert.deepEqual(page.next, { cursor: "10" });
});

test("a Codex page ends early once its turns carry 16 MiB, and the cursor continues", async () => {
  const x = fixture(Array.from({ length: 6 }, (_, index) => turn(index, [image(index)])));
  const first = await readPage(x.history, session, "thread");
  assert.equal(x.calls.length, 3, "three turns of 6 MiB reach the budget");
  assert.deepEqual(answers(first), ["answer 2", "answer 1", "answer 0"]);
  assert.deepEqual(first.next, { cursor: "3" });
  const second = await readPage(x.history, session, "thread", first.next);
  assert.deepEqual(answers(second), ["answer 5", "answer 4", "answer 3"]);
  assert.equal(second.next, null);
});

test("a Codex page with fewer turns than a page ends without a cursor", async () => {
  const x = fixture([turn(0), turn(1)]);
  const page = await readPage(x.history, session, "thread");
  assert.equal(x.calls.length, 2);
  assert.deepEqual(answers(page), ["answer 1", "answer 0"]);
  assert.equal(page.next, null);
});
