import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { codexReplyObserver } from "../../server/features/requests/codex-reply-stream.js";
import { nativePushValue } from "../../server/features/requests/native-push.js";
import { withCutReplies } from "../../server/features/chat/cut-replies.js";
import { AnswerControl } from "../../server/features/chat/answer-control.js";
import { TaskStopStore } from "../../server/features/chat/task-stop-store.js";
import { stoppedRow } from "../../server/features/chat/stopped-row.js";

/** The app-server's notifications, as Codex 0.180.0 sends them, and what comes of them. */
function codex() {
  const seen = [];
  const observe = codexReplyObserver({
    streamDelta: (id, text) => seen.push(["text", id, text]),
    streamText: () => {},
    streamCut: (id, place) => seen.push(["cut", id, place]),
    streamEnd: (id, options) => seen.push(["end", id ?? options.turn]),
  });
  const say = (method, params) =>
    observe({ method, params: { threadId: "c1", turnId: "t1", ...params } });
  return {
    seen,
    writes: (itemId, delta, more) =>
      say("item/agentMessage/delta", { itemId, delta, ...more }),
    completes: (id) =>
      say("item/completed", { item: { type: "agentMessage", id, text: "" } }),
    prompt: (id, more) =>
      say("item/started", { item: { type: "userMessage", id }, ...more }),
    ends: (status) => say("turn/completed", { turn: { id: "t1", status } }),
  };
}

test("a prompt that interrupts Codex's message reports what it cut", () => {
  const { seen, writes, prompt } = codex();
  prompt("u1");
  writes("m1", "First");
  // Another conversation's prompt (a subagent's) cuts nothing here.
  prompt("other", { threadId: "c2" });
  prompt("u2");
  prompt("u3");
  assert.deepEqual(seen, [
    ["text", "m1", "First"],
    ["cut", "m1", { before: "u2" }],
    ["end", "m1"],
  ]);
});

test("a completed message is recorded, and a repeated request replaces its text", () => {
  const done = codex();
  done.writes("m1", "Whole");
  done.completes("m1");
  done.prompt("u2");
  done.ends("interrupted");
  assert.ok(!done.seen.some(([kind]) => kind === "cut"));
  const again = codex();
  again.writes("m1", "Fir");
  again.writes("m2", "First");
  again.completes("m2");
  again.ends("completed");
  assert.ok(!again.seen.some(([kind]) => kind === "cut"));
});

test("an interrupt cuts the message its turn was writing", () => {
  const { seen, writes, ends } = codex();
  writes("m1", "First");
  ends("interrupted");
  assert.deepEqual(seen.slice(1), [
    ["cut", "m1", {}],
    ["end", "m1"],
    ["end", "t1"],
  ]);
});

test("a cut names its reply and its place", () => {
  const cut = { type: "stream-cut", runId: "m1", text: "First", thread: "c1" };
  assert.deepEqual(nativePushValue({ ...cut, turn: "t1", before: "u2", extra: 1 }), {
    ...cut,
    turn: "t1",
    before: "u2",
  });
  for (const wrong of [
    cut,
    { ...cut, turn: "t1", text: 1 },
    { ...cut, turn: "t1", runId: "../x" },
    { ...cut, turn: "t1", text: "x".repeat(64 * 1024 + 1) },
  ])
    assert.throws(() => nativePushValue(wrong));
});

const user = (id, timestamp) => ({ id, role: "user", text: id, timestamp });
const cutOf = (id, text, place) => ({
  id: `cut:${id}`,
  kind: "cut",
  at: 50,
  ...place,
  replies: [{ id, text }],
});
const shown = (rows) => rows.map((row) => row.notice ?? row.text);

test("a cut reply stands before its message, or before the stop, once", () => {
  const cuts = [
    cutOf("m1", "First", { before: "u2", run: "t1" }),
    cutOf("m2", "Second", { run: "t2" }),
  ];
  const rows = [
    user("u1", 10),
    user("u2", 40),
    stoppedRow("s1", { turn: "t1" }),
    stoppedRow("s2", { turn: "t2" }),
  ];
  const all = withCutReplies(rows, cuts);
  assert.deepEqual(shown(all), ["u1", "First", "u2", "stopped", "Second", "stopped"]);
  // Not later than the message it stands before, and it says nothing of a stop.
  assert.deepEqual(all[1], { id: "m1", role: "assistant", text: "First", timestamp: 40 });
  // Each page of the history brings its own, and a page without the place none.
  assert.deepEqual(shown(withCutReplies(rows.slice(1, 2), cuts)), ["First", "u2"]);
  assert.deepEqual(shown(withCutReplies(rows.slice(0, 1), cuts)), ["u1"]);
});

test("text the CLI recorded after all is not repeated", () => {
  const cuts = [cutOf("m1", "First words", { before: "u2" })];
  const reply = (id) => ({ id, role: "assistant", text: "First words and more" });
  for (const id of ["m1", "another-id"])
    assert.equal(withCutReplies([user("u1"), reply(id), user("u2")], cuts).length, 3);
});

test("the server keeps a cut once, also beside a stop and after a restart", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cut-replies-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const open = () =>
    new AnswerControl({ drivers: new Map(), stops: new TaskStopStore({ dataDir }) });
  const control = open();
  const session = { id: "s1" };
  const cut = { runId: "m1", text: "First", turn: "t1" };
  // A reconnected channel repeats its reports.
  control.cut("s1", cut);
  control.cut("s1", cut);
  control.cut("s1", { ...cut, runId: "m0", text: "  \n" });
  assert.equal(control.stops.cuts(session).length, 1);
  // The owner's stop heard the same text: one row, and the note is the owner's.
  control.stops.record(session, {
    id: "answer:t1",
    kind: "answer",
    run: "t1",
    since: 1,
    at: 2,
    replies: [{ id: "m1", text: "First" }],
  });
  const rows = open().rows(session, [user("u1"), stoppedRow("s", { turn: "t1" })]);
  assert.deepEqual(shown(rows), ["u1", "First", "stopped"]);
  assert.equal(rows[2].by, "owner");
});
