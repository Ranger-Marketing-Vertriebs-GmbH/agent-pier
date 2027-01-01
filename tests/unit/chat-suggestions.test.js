import test from "node:test";
import assert from "node:assert/strict";
import {
  ChatSuggestions,
  suggestionText,
} from "../../server/features/assistants/chat-suggestions.js";
import { conversationFeeds } from "../../server/features/assistants/conversation-feeds.js";
import { chatEventListener } from "../../server/features/assistants/gateway-wiring.js";
import { nextSuggestion } from "../../web/features/assistants/useChatSuggestion.js";

// The suggested next message from a runtime's event to a chat's viewers
// (chat-suggestions.js), over a service reduced to what that path reads.
function fixture(t) {
  const chat = { id: "c1", assistantId: "a1", runtimeSessionKey: "key-1" };
  const requests = [];
  const service = {
    chat,
    requests,
    context: { kind: "owner" },
    message: null,
    store: {
      getConversation: (id) => {
        if (id !== chat.id || chat.gone) throw new Error("notFound");
        return { ...chat };
      },
      conversationOfSession: (key) => (key === chat.runtimeSessionKey ? chat : null),
    },
    ledger: {
      latestRequest: () => requests.at(-1) || null,
      attemptFor: (id) => ({ id: `run-${id}`, runtimeRunId: null }),
    },
    queued: { get: () => service.message },
    teams: { store: { context: () => service.context } },
    runtime: {},
    generatedImages: { observeRun() {} },
  };
  service.suggestions = new ChatSuggestions(service);
  service.feeds = conversationFeeds(service, {
    read: async () => ({ messages: [], requests: [] }),
    runs: () => [],
    steps: () => [],
    debounceMs: 1,
  });
  t.after(() => service.feeds.close());
  const listen = (options = {}) => {
    const frames = [];
    const close = service.feeds.subscribe("c1", options, (frame) => frames.push(frame));
    return {
      frames,
      close,
      texts: () => frames.filter((f) => f.type === "suggestion").map((f) => f.text),
    };
  };
  const observe = chatEventListener(service);
  const suggest = (runId, text = "Show me the plan", sessionKey = "key-1") =>
    observe({
      kind: "suggestion",
      sessionKey,
      runId: null,
      suggestion: { runId, text },
      payload: {},
    });
  // The feed reads again after a change, as AssistantService.changed has it do.
  const changed = async () => {
    service.feeds.invalidate("c1");
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  return { service, listen, suggest, changed, requests };
}

test("a suggestion is one short line of plain text", () => {
  assert.equal(suggestionText("  Zeig mir den Plan?  "), "Zeig mir den Plan?");
  assert.equal(suggestionText("👩‍💻 x".padEnd(40, "x"))?.length, 40);
  assert.equal(suggestionText("x".repeat(120)).length, 120);
  for (const value of [
    null,
    undefined,
    7,
    { text: "Hi" },
    "",
    "   ",
    "x".repeat(121),
    "two\nlines",
    "two\u2028lines",
    "bell\u0007",
    "hidden \u202e order",
    "**bold** words",
    "- a list",
    "<b>html</b>",
    "/compact",
  ])
    assert.equal(suggestionText(value), null, JSON.stringify(value));
});

test("every viewer gets the suggestion, also one who joins or comes back", (t) => {
  const f = fixture(t);
  f.requests.push({ id: "1" });
  const first = f.listen();
  f.suggest("run-1");
  assert.deepEqual(first.frames.at(-1), {
    type: "suggestion",
    runId: "run-1",
    text: "Show me the plan",
  });
  assert.deepEqual(f.listen().texts(), ["Show me the plan"]);
  first.close();
  assert.deepEqual(f.listen().texts(), ["Show me the plan"]);
  // The owner reading a user's chat under her opt-in never gets it.
  assert.deepEqual(f.listen({ since: "2026-10-21T10:00:00.000Z" }).texts(), []);
});

test("nobody watching keeps it for the page opened next; an invalid one is none", (t) => {
  const f = fixture(t);
  f.requests.push({ id: "1" });
  f.suggest("run-1", "two\nlines");
  assert.deepEqual(f.listen().texts(), []);
  f.suggest("run-1", "And the costs?");
  assert.deepEqual(f.listen().texts(), ["And the costs?"]);
});

test("a message sent or queued ends it, and a late one never shows", async (t) => {
  for (const next of [
    (f) => f.requests.push({ id: "2" }),
    (f) => (f.service.message = { state: "waiting" }),
  ]) {
    const f = fixture(t);
    f.requests.push({ id: "1" });
    const viewer = f.listen();
    f.suggest("run-1");
    next(f);
    await f.changed();
    assert.deepEqual(viewer.texts(), ["Show me the plan", null]);
    f.suggest("run-1", "Too late");
    assert.deepEqual(viewer.texts(), ["Show me the plan", null]);
    assert.deepEqual(f.listen().texts(), []);
  }
});

test("a turn AgentPier did not send ends it with its first event", (t) => {
  const f = fixture(t);
  f.requests.push({ id: "1" });
  const viewer = f.listen();
  f.suggest("run-1");
  f.service.suggestions.follow("c1", "run-1");
  assert.deepEqual(viewer.texts(), ["Show me the plan"]);
  f.service.suggestions.follow("c1", "hermes-turn:x");
  assert.deepEqual(viewer.texts(), ["Show me the plan", null]);
});

test("a reset, replaced, archived or deleted chat holds none", (t) => {
  for (const change of [
    { runtimeSessionKey: "key-2" },
    { archivedAt: "2027-01-01T00:00:00.000Z" },
    { userReleased: true },
    { gone: true },
  ]) {
    const f = fixture(t);
    f.requests.push({ id: "1" });
    f.suggest("run-1");
    assert.ok(f.service.suggestions.of("c1"));
    Object.assign(f.service.chat, change);
    assert.equal(f.service.suggestions.of("c1"), null, JSON.stringify(change));
  }
  // One of the session the chat left is nobody's.
  const f = fixture(t);
  f.requests.push({ id: "1" });
  f.suggest("run-1", "Old", "key-0");
  assert.equal(f.service.suggestions.of("c1"), null);
});

test("only a person's own turn is followed by one", (t) => {
  for (const [context, offered] of [
    [{ kind: "owner" }, true],
    [{ kind: "user" }, true],
    [{ kind: "telegram" }, true],
    [{ kind: "owner", goal: true }, false],
    [{ kind: "internal" }, false],
    [{ kind: "unknown" }, false],
  ]) {
    const f = fixture(t);
    f.requests.push({ id: "1" });
    f.service.context = context;
    f.suggest("run-1");
    assert.equal(!!f.service.suggestions.of("c1"), offered, JSON.stringify(context));
  }
});

test("the page reads the frame as a suggestion, its end, or another frame", () => {
  assert.deepEqual(nextSuggestion({ type: "suggestion", runId: "r", text: "Hi" }), {
    runId: "r",
    text: "Hi",
  });
  assert.equal(nextSuggestion({ type: "suggestion", runId: null, text: null }), null);
  assert.equal(nextSuggestion({ type: "steps", runId: "r" }), undefined);
});
