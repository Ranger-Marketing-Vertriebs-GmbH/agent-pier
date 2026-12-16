// The idea a Mods page launch puts into the new session's chat input
// (web/features/chat/chat-draft-seed.js): under the session's own draft key, never
// sent, never in the way of the launch.
import test from "node:test";
import assert from "node:assert/strict";
import { ChatDraft, deliveryScope } from "../../web/features/chat/chat-draft.js";
import { seedChatDraft } from "../../web/features/chat/chat-draft-seed.js";

function storage() {
  const values = new Map();
  return {
    getItem: (k) => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: (k) => values.delete(k),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
}
const lock = (name, operation) => Promise.resolve().then(operation);
const session = {
  id: "s-1",
  accountId: "a-1",
  tool: "claude",
  createdAt: "2026-12-16T09:00:00.000Z",
};

test("the idea lands under the key the session's chat reads", async () => {
  const store = storage();
  const scopes = [];
  await seedChatDraft(session, "Write an AgentPier mod: notes", {
    draftOf: (scope) => {
      scopes.push(scope);
      return new ChatDraft(store, scope, lock);
    },
  });
  assert.deepEqual(scopes, [deliveryScope(session)]);
  // The chat opens its draft from the same session record later.
  const chat = new ChatDraft(store, deliveryScope(session), lock);
  assert.equal(chat.getSnapshot().text, "Write an AgentPier mod: notes");
  assert.equal(chat.getSnapshot().outbox, null);
});

test("text already in the draft is kept, the idea follows it", async () => {
  const store = storage();
  const first = new ChatDraft(store, deliveryScope(session), lock);
  await first.change({ text: "my note" });
  await seedChatDraft(session, "idea", {
    draftOf: (scope) => new ChatDraft(store, scope, lock),
  });
  assert.equal(
    new ChatDraft(store, deliveryScope(session), lock).getSnapshot().text,
    "my note\nidea",
  );
});

test("a draft with a message on its way is left alone", async () => {
  let changed = false;
  await seedChatDraft(session, "idea", {
    draftOf: () => ({
      getSnapshot: () => ({ text: "", outbox: { id: "m" } }),
      change: async () => {
        changed = true;
      },
    }),
  });
  assert.equal(changed, false);
});

test("a failing draft is swallowed, and a held lock does not hold the launch", async () => {
  await seedChatDraft(session, "idea", {
    draftOf: () => {
      throw new Error("storage gone");
    },
  });
  await seedChatDraft(session, "idea", {
    draftOf: () => ({
      getSnapshot: () => ({ text: "" }),
      change: () => Promise.reject(new Error("quota")),
    }),
  });
  const started = Date.now();
  await seedChatDraft(session, "idea", {
    wait: 50,
    draftOf: () => ({
      getSnapshot: () => ({ text: "" }),
      // Another tab holds the lock and never lets go.
      change: () => new Promise(() => {}),
    }),
  });
  assert.ok(Date.now() - started < 1000);
});
