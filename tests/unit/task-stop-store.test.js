import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TaskStopStore } from "../../server/features/chat/task-stop-store.js";

function dataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-stops-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const s1 = { id: "s1" };

test("stops live in an AgentPier-only folder, not in the session's native folder", (t) => {
  const dir = dataDir(t);
  fs.mkdirSync(path.join(dir, "native-sessions", "s1"), { recursive: true });
  fs.writeFileSync(path.join(dir, "native-sessions", "s1", "s1.launch.json"), "{}");
  const store = new TaskStopStore({ dataDir: dir });
  store.record(s1, { id: "a", kind: "agent", at: 1 });
  assert.ok(fs.existsSync(path.join(dir, "task-stops", "s1.json")));
  assert.deepEqual(fs.readdirSync(path.join(dir, "native-sessions", "s1")), [
    "s1.launch.json",
  ]);
  assert.equal(fs.statSync(path.join(dir, "task-stops")).mode & 0o077, 0);
  assert.equal(new TaskStopStore({ dataDir: dir }).has(s1, "a"), true);
});

test("forget removes the file and the cached stops", (t) => {
  const dir = dataDir(t);
  const store = new TaskStopStore({ dataDir: dir });
  store.record(s1, { id: "a", kind: "agent", at: 1 });
  store.forget("s1");
  assert.equal(fs.existsSync(path.join(dir, "task-stops", "s1.json")), false);
  assert.equal(store.has(s1, "a"), false);
  assert.equal(new TaskStopStore({ dataDir: dir }).has(s1, "a"), false);
});

test("an invalid session id never becomes a path", (t) => {
  const dir = dataDir(t);
  const store = new TaskStopStore({ dataDir: dir });
  for (const id of ["../x", "a/b", "", ".hidden", "x".repeat(81), 5, null]) {
    assert.equal(store.has({ id }, "a"), false);
    assert.throws(() => store.record({ id }, { id: "a", kind: "agent", at: 1 }));
    assert.doesNotThrow(() => store.forget(id));
  }
  assert.equal(fs.existsSync(path.join(dir, "task-stops")), false);
  assert.equal(fs.existsSync(path.join(dir, "x.json")), false);
});

test("at most 100 stops are kept", (t) => {
  const dir = dataDir(t);
  const store = new TaskStopStore({ dataDir: dir });
  for (let i = 0; i < 105; i += 1)
    store.record(s1, { id: `t${i}`, kind: "shell", at: i });
  const saved = JSON.parse(
    fs.readFileSync(path.join(dir, "task-stops", "s1.json"), "utf8"),
  );
  assert.equal(saved.stops.length, 100);
  assert.equal(saved.stops[0].id, "t5");
});

test("a mark keeps its time, the stopped run and whether the task only ended", (t) => {
  const dir = dataDir(t);
  const store = new TaskStopStore({ dataDir: dir });
  store.record(s1, { id: "a", kind: "agent", at: 5, run: "turn-1" });
  store.record(s1, { id: "b", kind: "shell", at: 6, ended: true });
  const again = new TaskStopStore({ dataDir: dir });
  assert.deepEqual(again.get(s1, "a"), { id: "a", kind: "agent", at: 5, run: "turn-1" });
  assert.deepEqual(again.get(s1, "b"), { id: "b", kind: "shell", at: 6, ended: true });
  assert.equal(again.get(s1, "c"), null);
});

test("remove drops one mark and keeps the others", (t) => {
  const dir = dataDir(t);
  const store = new TaskStopStore({ dataDir: dir });
  store.record(s1, { id: "a", kind: "agent", at: 1 });
  store.record(s1, { id: "b", kind: "agent", at: 2 });
  store.remove(s1, "a");
  store.remove(s1, "missing");
  assert.equal(store.has(s1, "a"), false);
  const again = new TaskStopStore({ dataDir: dir });
  assert.deepEqual([again.has(s1, "a"), again.has(s1, "b")], [false, true]);
});

test("replies cut short have limits of their own and never push out a stop", (t) => {
  const dir = dataDir(t);
  const store = new TaskStopStore({ dataDir: dir });
  store.record(s1, { id: "task", kind: "shell", at: 0 });
  const stop = { kind: "answer", run: "t", replies: [{ id: "r", text: "stopped" }] };
  store.record(s1, { ...stop, id: "answer:t", at: 1 });
  const cut = (i, text) =>
    store.record(s1, {
      id: `cut:${i}`,
      kind: "cut",
      at: i,
      before: `u${i}`,
      replies: [{ id: `m${i}`, text }],
    });
  for (let i = 0; i < 305; i += 1) cut(i, "x");
  assert.equal(store.cuts(s1).length, 300);
  assert.equal(store.cuts(s1)[0].id, "cut:5");
  // 1 MiB of text per session: the oldest goes first, a stop keeps its mark.
  for (let i = 400; i < 417; i += 1) cut(i, "y".repeat(64 * 1024));
  const again = new TaskStopStore({ dataDir: dir });
  assert.equal(again.cuts(s1).length, 16);
  assert.equal(again.cuts(s1)[0].before, "u401");
  assert.equal(again.has(s1, "task"), true);
  assert.deepEqual(again.answers(s1), [
    { id: "answer:t", kind: "answer", at: 1, run: "t" },
  ]);
});
