import test from "node:test";
import assert from "node:assert/strict";
import {
  ChatDraft,
  deliveryNotices,
  deliveryScope,
} from "../../web/features/chat/chat-draft.js";
test("older pages cannot hide a new legacy handoff notice after reload", async () => {
  const data = new Map();
  const storage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
    key: (index) => [...data.keys()][index],
    get length() {
      return data.size;
    },
  };
  const scope = deliveryScope({
    id: "isolated-audit",
    accountId: "local",
    tool: "claude",
  });
  const lock = async (_name, fn) => fn();
  const draft = new ChatDraft(storage, scope, lock);
  const currentWindow = [
    {
      id: "current-user",
      role: "user",
      text: "Different recent prompt",
      timestamp: "2026-09-12T10:00:00Z",
    },
  ];
  await draft.change({ text: "weiter" });
  await draft.enqueue("new-delivery", currentWindow);
  await draft.receipt({ deliveryId: "new-delivery", status: "handed-off" });
  assert.equal(deliveryNotices(draft.getSnapshot(), currentWindow).length, 1);
  const oldPage = [
    {
      id: "old-user-from-yesterday",
      role: "user",
      text: "weiter",
      timestamp: "2026-09-11T10:00:00Z",
    },
    ...currentWindow,
  ];
  await draft.observeMessages(oldPage);
  const reloaded = new ChatDraft(storage, scope, lock);
  assert.equal(reloaded.getSnapshot().recent[0].matchedMessageId, undefined);
  assert.equal(deliveryNotices(reloaded.getSnapshot(), oldPage).length, 1);
  assert.equal(deliveryNotices(reloaded.getSnapshot(), currentWindow).length, 1);
});

function memoryStorage() {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: (key) => data.delete(key),
    key: (index) => [...data.keys()][index],
    get length() {
      return data.size;
    },
  };
}

async function accepted(draft, sends) {
  for (const send of sends) {
    await draft.change({ text: send.text });
    await draft.enqueue(send.id, []);
    await draft.receipt({
      deliveryId: send.id,
      status: "accepted",
      confirmation: "events",
      acceptedAt: send.row,
      observation: { generation: 1, hash: send.id, startedAt: send.sent, baseline: [] },
    });
  }
}
const userRow = (send) => ({
  id: `row-${send.id}`,
  role: "user",
  text: send.text,
  timestamp: send.row,
});

test("an accepted message whose row lies further back is not pinned below the newest turn", async () => {
  const scope = deliveryScope({ id: "long-session", accountId: "local", tool: "codex" });
  const draft = new ChatDraft(memoryStorage(), scope, async (_name, fn) => fn());
  // Sent a day apart; this browser saw neither of the first two rows while they
  // were on the newest page (it was away, or the chat could not be read then).
  const sends = [
    { id: "steer", text: "How is it going?", sent: 1_000_000, row: 1_006_000 },
    { id: "older", text: "That got worse", sent: 95_000_000, row: 95_001_000 },
    { id: "newest", text: "Better now", sent: 97_000_000, row: 97_000_500 },
  ];
  await accepted(draft, sends);
  const newestPage = [
    { id: "answer-before", role: "assistant", text: "My favourite is B" },
    userRow(sends[2]),
    { id: "answer", role: "assistant", text: "Very good" },
  ];
  await draft.observeMessages(newestPage);
  assert.deepEqual(deliveryNotices(draft.getSnapshot(), newestPage), []);
});

test("an accepted message with no later user row stays visible until its row arrives", async () => {
  const scope = deliveryScope({ id: "fresh-session", accountId: "local", tool: "codex" });
  const draft = new ChatDraft(memoryStorage(), scope, async (_name, fn) => fn());
  const send = { id: "only", text: "Continue", sent: 5_000_000, row: 5_000_400 };
  await accepted(draft, [send]);
  // The CLI has not written the row yet; an older user row proves nothing.
  const page = [
    { id: "earlier", role: "user", text: "Start", timestamp: 4_000_000 },
    { id: "answer", role: "assistant", text: "Done" },
  ];
  assert.deepEqual(
    deliveryNotices(draft.getSnapshot(), page).map((item) => item.id),
    ["only"],
  );
  assert.deepEqual(deliveryNotices(draft.getSnapshot(), [...page, userRow(send)]), []);
});

test("an accepted message is not pinned when a long turn filled the newest page with later rows", async () => {
  const scope = deliveryScope({ id: "long-turn", accountId: "local", tool: "codex" });
  const draft = new ChatDraft(memoryStorage(), scope, async (_name, fn) => fn());
  const send = { id: "start", text: "Fix the bridges", sent: 1_000_000, row: 1_000_500 };
  await accepted(draft, [send]);
  // Fifty tool rows of the same turn, all after the acceptance, no user row.
  const page = Array.from({ length: 50 }, (_, i) => ({
    id: `tool-${i}`,
    role: "tool",
    text: "ls",
    timestamp: 2_000_000 + i,
  }));
  const ids = (earlier) =>
    deliveryNotices(draft.getSnapshot(), page, "current", earlier).map((item) => item.id);
  assert.deepEqual(ids(true), []);
  // Without older history the window is the whole conversation: keep the notice.
  assert.deepEqual(ids(false), ["start"]);
  // A row without a time proves nothing.
  page.push({ id: "untimed", role: "assistant", text: "Working" });
  assert.deepEqual(ids(true), ["start"]);
});

test("Codex app-server rows carry their start time", async () => {
  const { normalizeCodex } =
    await import("../../server/features/chat/history-parsers.js");
  const { messages } = normalizeCodex({
    turns: [
      {
        id: "turn",
        items: [
          {
            type: "agentMessage",
            id: "a",
            text: "On it",
            startedAtMs: 1_797_452_277_666,
          },
          {
            type: "commandExecution",
            id: "c",
            command: "ls",
            aggregatedOutput: "",
            status: "completed",
            exitCode: 0,
            startedAtMs: 1_797_452_281_284,
          },
        ],
      },
    ],
  });
  assert.deepEqual(
    messages.map((message) => message.timestamp),
    [1_797_452_277_666, 1_797_452_281_284],
  );
});
