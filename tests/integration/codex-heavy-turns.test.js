import test from "node:test";
import assert from "node:assert/strict";
import { readPage } from "../../server/features/clis/codex/history.js";
import { codexTurnStore } from "../helpers/codex-turn-store.js";

// A Codex session that generates images keeps each one inline in its history items
// (up to 4 MB). Ten such turns in one answer reached 152 MB, more than the history
// client accepts, and the chat then stayed on its saved state. A page therefore lists
// turns without items, one at a time, and reads each turn's items in small pages.
const MIB = 1024 * 1024;
const session = { cwd: "/project", accountId: "fixture" };
function fixture(turns) {
  const store = codexTurnStore(turns);
  const client = {
    request: async (method, params) =>
      (await store(method, params)) ?? { thread: { id: "thread", cwd: "/project" } },
  };
  return {
    calls: store.calls,
    history: { codexRequest: (_session, operation) => operation(client) },
  };
}
const turn = (index, extra = []) => ({
  id: `turn-${index}`,
  status: "completed",
  items: [
    { id: `answer-${index}`, type: "agentMessage", text: `answer ${index}` },
    ...extra,
  ],
});
const methods = (calls, method) => calls.filter((call) => call.method === method);
const answers = (page) =>
  page.messages.filter((message) => /^answer-/.test(message.id)).map((m) => m.text);

test("a Codex page asks for turns without items one at a time and holds ten light turns", async () => {
  // Newest first, as the app-server lists them.
  const x = fixture(Array.from({ length: 12 }, (_, index) => turn(index)));
  const page = await readPage(x.history, session, "thread");
  const lists = methods(x.calls, "thread/turns/list");
  assert.equal(lists.length, 10);
  assert.ok(lists.every((call) => call.params.limit === 1));
  assert.ok(lists.every((call) => call.params.itemsView === "notLoaded"));
  assert.equal(methods(x.calls, "thread/items/list").length, 10);
  assert.deepEqual(
    answers(page),
    Array.from({ length: 10 }, (_, index) => `answer ${9 - index}`),
  );
  assert.deepEqual(page.next, { cursor: "10" });
});

test("a turn beyond the 16 MiB budget ends the page inside the turn and the next page continues it", async () => {
  const text = "x".repeat(MIB);
  // Twenty items of 1 MiB: items come eight per request, so two requests (16 MiB)
  // reach the budget and four items stay behind.
  const heavy = {
    id: "heavy",
    status: "failed",
    error: { message: "late failure" },
    items: Array.from({ length: 20 }, (_, index) => ({
      id: `item-${index}`,
      type: "agentMessage",
      text,
    })),
  };
  const x = fixture([heavy, turn(1)]);
  const first = await readPage(x.history, session, "thread");
  assert.equal(methods(x.calls, "thread/items/list").length, 2);
  // The turn's failure belongs to its end, so only this first page shows it.
  assert.deepEqual(
    first.messages.map((m) => m.id),
    [
      ...Array.from({ length: 16 }, (_, index) => `item-${index + 4}`),
      "codex-turn-error:heavy",
    ],
  );
  assert.deepEqual(first.next, { turn: "heavy", items: "16", cursor: "1" });
  const second = await readPage(x.history, session, "thread", first.next);
  // The older part of the turn comes first, then the older turns, with no repeats.
  assert.deepEqual(
    second.messages.map((m) => m.id),
    ["answer-1", "item-0", "item-1", "item-2", "item-3"],
  );
  assert.equal(second.next, null);
  assert.deepEqual(
    [...second.messages, ...first.messages].map((m) => m.id),
    [
      "answer-1",
      ...Array.from({ length: 20 }, (_, index) => `item-${index}`),
      "codex-turn-error:heavy",
    ],
  );
});

test("a generated image does not count toward the budget", async () => {
  const result = "A".repeat(6 * MIB);
  const image = (index) => ({ id: `image-${index}`, type: "imageGeneration", result });
  // Ten turns of 6 MiB would be 60 MiB; without the image data they all fit one page.
  const x = fixture(
    Array.from({ length: 11 }, (_, index) => turn(index, [image(index)])),
  );
  const page = await readPage(x.history, session, "thread");
  assert.equal(methods(x.calls, "thread/turns/list").length, 10);
  assert.deepEqual(
    answers(page),
    Array.from({ length: 10 }, (_, index) => `answer ${9 - index}`),
  );
  assert.deepEqual(page.next, { cursor: "10" });
  assert.ok(JSON.stringify(page).length < MIB, "no image data reaches the page");
});

test("a Codex page with fewer turns than a page ends without a cursor", async () => {
  const x = fixture([turn(0), turn(1)]);
  const page = await readPage(x.history, session, "thread");
  assert.equal(methods(x.calls, "thread/turns/list").length, 2);
  assert.deepEqual(answers(page), ["answer 1", "answer 0"]);
  assert.equal(page.next, null);
});
