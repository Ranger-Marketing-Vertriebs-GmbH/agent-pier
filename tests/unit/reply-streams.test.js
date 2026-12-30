import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { ReplyStreams } from "../../server/features/chat/reply-streams.js";
import {
  endedReplyGraceMs,
  nextReplies,
  replyGraces,
  transcriptRows,
  visibleReplies,
  withoutEnded,
} from "../../web/features/chat/reply-stream.js";

function streams(t, options = {}) {
  const ended = [];
  const value = new ReplyStreams({
    flushMs: 1,
    onEnd: (id) => ended.push(id),
    ...options,
  });
  t.after(() => value.close());
  return { value, ended };
}
const flushed = () => delay(10);

test("each subscriber gets its own offsets; a new one gets the whole text", async (t) => {
  const { value } = streams(t);
  const a = [];
  value.subscribe("s", (frame) => a.push(frame));
  value.streamText("s", "r", { text: "Hel", turn: "t1" });
  await flushed();
  value.streamText("s", "r", { text: "lo", from: 3 });
  await flushed();
  assert.deepEqual(
    a.map(({ from, text }) => [from, text]),
    [
      [0, "Hel"],
      [3, "lo"],
    ],
  );
  assert.equal(a[0].turn, "t1");
  const b = [];
  value.subscribe("s", (frame) => b.push(frame));
  assert.deepEqual(
    b.map(({ from, text }) => [from, text]),
    [[0, "Hello"]],
  );
  // No sequence number: offsets alone order the text.
  assert.equal("sequence" in b[0], false);
});

test("an append that does not continue the held text is refused", (t) => {
  const { value } = streams(t);
  assert.equal(value.streamText("s", "r", { text: "abc", from: 2 }), false, "no run");
  value.streamText("s", "r", { text: "abc" });
  assert.equal(value.streamText("s", "r", { text: "x", from: 5 }), false, "gap");
  assert.equal(value.runs("s").r.text, "abc");
});

test("a rewrite sends the whole text again", async (t) => {
  const { value } = streams(t);
  const frames = [];
  value.subscribe("s", (frame) => frames.push(frame));
  value.streamText("s", "r", { text: "first" });
  await flushed();
  value.streamText("s", "r", { text: "other" });
  await flushed();
  assert.deepEqual(
    frames.map(({ from, text }) => [from, text]),
    [
      [0, "first"],
      [0, "other"],
    ],
  );
});

test("token-sized appends are coalesced", async (t) => {
  const { value } = streams(t, { flushMs: 30 });
  const frames = [];
  value.subscribe("s", (frame) => frames.push(frame));
  let text = "";
  for (const part of ["a", "b", "c", "d"]) {
    value.streamText("s", "r", { text: part, from: text.length });
    text += part;
  }
  await delay(60);
  assert.deepEqual(
    frames.map(({ text }) => text),
    ["abcd"],
  );
});

test("text and runs are capped", async (t) => {
  const { value } = streams(t, { maxText: 10, maxRuns: 2 });
  value.streamText("s", "r", { text: "0123456789abc" });
  assert.equal(value.runs("s").r.text, "0123456789");
  // Appends past the cap keep the first part.
  assert.equal(value.streamText("s", "r", { text: "more", from: 13 }), true);
  assert.equal(value.runs("s").r.text, "0123456789");
  value.streamText("s", "r2", { text: "x" });
  value.streamText("s", "r3", { text: "y" });
  assert.deepEqual(Object.keys(value.runs("s")), ["r2", "r3"], "oldest forgotten");
});

test("an ended run, or every run of an ended turn, is dropped and announced", async (t) => {
  const { value, ended } = streams(t);
  const frames = [];
  value.subscribe("s", (frame) => frames.push(frame));
  value.streamText("s", "a", { text: "A", turn: "t1" });
  value.streamText("s", "b", { text: "B", turn: "t1" });
  value.streamText("s", "c", { text: "C", turn: "t2" });
  await flushed();
  value.endStream("s", "a");
  value.endStream("s", undefined, { turn: "t1" });
  assert.deepEqual(Object.keys(value.runs("s")), ["c"]);
  assert.deepEqual(
    frames.filter((f) => f.type === "stream-end").map((f) => f.runId),
    ["a", "b"],
  );
  assert.deepEqual(ended, ["s", "s"], "the chat reads its transcript again");
  value.endStream("s");
  assert.deepEqual(value.runs("s"), {});
  assert.equal(value.sessions.has("s"), true, "kept while subscribed");
});

test("a run that ends before its first flush still reaches its viewers", (t) => {
  // Claude Code fires a short final message's MessageDisplay and Stop within a
  // few milliseconds: the run ends while its text still waits for the flush.
  const { value } = streams(t, { flushMs: 1000 });
  const frames = [];
  value.subscribe("s", (frame) => frames.push(frame));
  value.streamText("s", "last", { text: "Summary.", turn: "t1", order: 1 });
  value.streamText("s", "empty", { text: "", turn: "t1", order: 2 });
  value.endStream("s", undefined, { turn: "t1" });
  assert.deepEqual(
    frames.map(({ type, runId, from, text, order }) => [type, runId, from, text, order]),
    [
      ["stream", "last", 0, "Summary.", 1],
      ["stream-end", "last", undefined, undefined, undefined],
    ],
  );
  // An evicted run the viewer never saw stays unannounced.
  const { value: few } = streams(t, { flushMs: 1000, maxRuns: 1 });
  const seen = [];
  few.subscribe("s", (frame) => seen.push(frame));
  few.streamText("s", "old", { text: "old" });
  few.streamText("s", "new", { text: "new" });
  assert.deepEqual(seen, []);
});

test("a run that goes quiet expires and nothing is kept without viewers", async (t) => {
  const { value } = streams(t, { idleMs: 30 });
  value.streamText("s", "r", { text: "stuck" });
  await delay(80);
  assert.deepEqual(value.runs("s"), {});
  assert.equal(value.sessions.size, 0);
});

test("a quiet run expires while another reply keeps streaming", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const { value, ended } = streams(t, { idleMs: 100 });
  let browser = new Map();
  value.subscribe("s", (frame) => {
    browser = nextReplies(browser, frame);
  });
  value.streamText("s", "stuck", { text: "Unfinished reply" });
  t.mock.timers.tick(50);
  value.streamText("s", "active", { text: "Still" });
  t.mock.timers.tick(40);
  value.streamText("s", "active", { text: "Still writing" });
  t.mock.timers.tick(10);

  assert.equal(browser.get("stuck").ended, true);
  assert.deepEqual([...withoutEnded(browser, "stuck").keys()], ["active"]);
  assert.deepEqual(Object.keys(value.runs("s")), ["active"]);
  assert.deepEqual(ended, ["s"], "expiry refreshes the transcript");

  // A reconnect must not replay the stale draft, and the active run gets its
  // own full idle interval after its last update.
  const reconnected = [];
  value.subscribe("s", (frame) => reconnected.push(frame));
  assert.deepEqual(
    reconnected.map((frame) => frame.runId),
    ["active"],
  );
  t.mock.timers.tick(89);
  assert.equal(browser.get("active").ended, undefined);
  t.mock.timers.tick(1);
  assert.equal(browser.get("active").ended, true);
  assert.deepEqual(value.runs("s"), {});
});

test("the browser folds frames by offset and refuses a gap", () => {
  let runs = new Map();
  runs = nextReplies(runs, { type: "stream", runId: "r", from: 0, text: "Hi", order: 0 });
  runs = nextReplies(runs, { type: "stream", runId: "r", from: 2, text: " there" });
  assert.equal(runs.get("r").text, "Hi there");
  assert.equal(
    nextReplies(runs, { type: "stream", runId: "r", from: 3, text: "x" }),
    null,
  );
  assert.equal(
    nextReplies(runs, { type: "stream", runId: "x", from: 1, text: "x" }),
    null,
  );
  runs = nextReplies(runs, { type: "stream-end", runId: "r" });
  assert.equal(runs.get("r").ended, true);
  assert.equal(withoutEnded(runs, "r").size, 0);
});

test("each ended run keeps its own grace", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let runs = new Map();
  const graces = replyGraces((runId) => (runs = withoutEnded(runs, runId)));
  const frame = (value) => {
    runs = nextReplies(runs, value);
    if (value.type === "stream-end") graces.start(value.runId);
  };
  const say = (runId) => frame({ type: "stream", runId, from: 0, text: runId });
  const end = (runId) => frame({ type: "stream-end", runId });
  const shown = () => [...runs.keys()].join();
  for (const runId of ["a", "b", "c"]) say(runId);
  end("a");
  t.mock.timers.tick(4000);
  end("b");
  t.mock.timers.tick(endedReplyGraceMs - 4000);
  assert.equal(shown(), "b,c", "a's grace is over, b's is not");
  t.mock.timers.tick(3999);
  assert.equal(shown(), "b,c");
  t.mock.timers.tick(1);
  assert.equal(shown(), "c", "a run being written has none");

  // A run that goes on after its end and ends again waits its full time again.
  end("c");
  t.mock.timers.tick(4000);
  say("c");
  end("c");
  t.mock.timers.tick(4999);
  assert.equal(shown(), "c");
  graces.clear();
  t.mock.timers.tick(endedReplyGraceMs);
  assert.equal(shown(), "c", "nothing is left to run after clear()");
});

// OpenCode's history holds a text while it is written, under the id of its live run,
// and is not read again before the text ends.
test("a live reply that outgrew its transcript message shows instead of it", (t) => {
  const { value } = streams(t, { flushMs: 60000 });
  const user = { id: "u", role: "user", text: "Q" };
  const id = "msg_1:0";
  const history = (text) => ({
    providerSessionId: "main",
    messages: text ? [user, { id, role: "assistant", text }] : [user],
  });
  const viewer = () => {
    let runs = new Map();
    value.subscribe("s", (frame) => (runs = nextReplies(runs, frame)));
    return (snapshot) => {
      const live = visibleReplies(runs, snapshot);
      const rows = transcriptRows(snapshot.messages, live);
      return [...rows.slice(1), ...live].map((shown) => shown.text);
    };
  };
  const stream = (text) => {
    value.streamText("s", id, { text, turn: "msg_1" });
    for (const entry of value.sessions.values())
      for (const subscriber of entry.subscribers)
        for (const [runId, run] of entry.runs) value.streamTo(subscriber, runId, run);
  };
  const first = viewer();
  stream("part1 ");
  assert.deepEqual(first(history("")), ["part1 "]);
  assert.deepEqual(first(history("part1 ")), ["part1 "], "the same text shows once");
  stream("part1 part2 ");
  assert.deepEqual(first(history("part1 ")), ["part1 part2 "], "the text grows");
  // A page loaded now starts with a later snapshot and gets the whole run.
  const reloaded = viewer();
  assert.deepEqual(reloaded(history("part1 part2 ")), ["part1 part2 "]);
  stream("part1 part2 part3");
  for (const shown of [first, reloaded])
    assert.deepEqual(shown(history("part1 part2 ")), ["part1 part2 part3"]);
  // It ends before the history is read again: the text must not shrink meanwhile.
  value.endStream("s", id);
  assert.deepEqual(first(history("part1 ")), ["part1 part2 part3"]);
  const done = history("part1 part2 part3");
  assert.deepEqual(first(done), ["part1 part2 part3"]);
  assert.equal(transcriptRows(done.messages, []), done.messages);
});

test("a transcript message that is no beginning of its live reply stays", () => {
  const row = { id: "r", role: "assistant", text: "Rewritten text" };
  const snapshot = { messages: [row] };
  const runs = (text) => new Map([["r", { runId: "r", text }]]);
  // Longer than the stream may hold, changed at the end, or the same.
  for (const text of ["Rewritten", "Another text, and longer", "Rewritten text\n"])
    assert.deepEqual(visibleReplies(runs(text), snapshot), [], text);
});

test("a live reply gives way to its transcript message by id, order or text", () => {
  const runs = (list) => new Map(list.map((run) => [run.runId, run]));
  const history = (...rows) => ({ providerSessionId: "main", messages: rows });
  const user = { id: "u", role: "user", text: "Q" };
  // Codex items and OpenCode parts keep their id in the history.
  assert.deepEqual(
    visibleReplies(
      runs([{ runId: "item", text: "Hello" }]),
      history(user, { id: "item", role: "assistant", text: "Hello!" }),
    ),
    [],
  );
  // Claude: two messages in one turn, the first is in the transcript already.
  const claude = runs([
    { runId: "m2", text: "Second", turn: "t", order: 1 },
    { runId: "m1", text: "First draft", turn: "t", order: 0 },
  ]);
  const old = { id: "old", role: "assistant", text: "Earlier turn" };
  assert.deepEqual(
    visibleReplies(claude, history(old, user)).map((run) => run.runId),
    ["m1", "m2"],
    "in reply order",
  );
  assert.deepEqual(
    visibleReplies(
      claude,
      history(old, user, { id: "j1", role: "assistant", text: "First (final)" }),
    ).map((run) => run.runId),
    ["m2"],
  );
  // Claude Code reports no hook on an interrupt: the draft stays a live run, while
  // its transcript adds the partial reply and an interrupt marker as a user row.
  for (const marker of [
    "[Request interrupted by user]",
    "[Request interrupted by user for tool use]",
  ])
    assert.deepEqual(
      visibleReplies(
        runs([{ runId: "cut", text: "1. One\n2. Two\n", turn: "t", order: 0 }]),
        history(
          user,
          { id: "partial", role: "assistant", text: "1. One\n2. Two\n3. Thr" },
          { id: "mark", role: "user", text: marker },
        ),
      ),
      [],
      marker,
    );
  // A reply of the current turn that starts with the streamed text replaces it.
  assert.deepEqual(
    visibleReplies(
      runs([{ runId: "p", text: "Partial" }]),
      history(user, { id: "z", role: "assistant", text: "Partial and done" }),
    ),
    [],
  );
  // Another conversation's thread (a sub-agent) never shows.
  assert.deepEqual(
    visibleReplies(runs([{ runId: "s", text: "Sub", thread: "child" }]), history(user)),
    [],
  );
});
