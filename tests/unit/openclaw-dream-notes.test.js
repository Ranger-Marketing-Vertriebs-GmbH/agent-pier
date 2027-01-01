import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { dayNotes } from "../../server/features/assistants/runtimes/openclaw/dreams/openclaw-dream-notes.js";

const start = Date.UTC(2026, 11, 26, 2);
const minute = 60000;

// A workspace whose notes changed the given minutes after `start`.
function workspace(t, notes) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dream-notes-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, text, minutes] of notes) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    fs.utimesSync(file, new Date(start), new Date(start + minutes * minute));
  }
  return root;
}
const read = (root, extra = {}) =>
  dayNotes({ root, since: start, budget: 24000, now: start + 1e9, ...extra });
const names = ({ notes }) => notes.map(({ name }) => name);

test("reads the day notes changed since the last night, oldest change first", async (t) => {
  const root = workspace(t, [
    ["memory/2026-12-26.md", "today", 9],
    ["memory/2026-12-25-trip.md", "trip", 3],
    ["memory/2026-12-20.md", "old", -1],
    ["memory/projects.md", "no day", 5],
    ["memory/lead/2026-12-26.md", "the lead's", 5],
    ["memory/dreaming/2026-12-26.md", "old dream", 5],
    ["memory/.dreams/2026-12-26.md", "corpus", 5],
    ["2026-12-26.md", "elsewhere", 5],
  ]);
  const found = await read(root);
  assert.deepEqual(found.notes, [
    { name: "memory/2026-12-25-trip.md", text: "trip", cut: false },
    { name: "memory/2026-12-26.md", text: "today", cut: false },
  ]);
  assert.equal(found.until, start + 9 * minute);
  // The next night reads none of them again, until one changes.
  assert.deepEqual(await read(root, { since: found.until }), { notes: [], until: null });
  assert.equal(fs.readFileSync(path.join(root, "memory/2026-12-26.md"), "utf8"), "today");
});

test("what does not fit waits for the next night; a long note gives its newest part", async (t) => {
  const long = `${"ä".repeat(900)}END`;
  const root = workspace(t, [
    ["memory/2026-12-24.md", long, 1],
    ["memory/2026-12-25.md", "b".repeat(300), 2],
    ["memory/2026-12-26.md", "c", 3],
  ]);
  const first = await read(root, { budget: 400 });
  assert.deepEqual(names(first), ["memory/2026-12-24.md"]);
  assert.equal(first.notes[0].text, `${"ä".repeat(197)}END`);
  assert.equal(first.notes[0].cut, true);
  const second = await read(root, { budget: 400, since: first.until });
  assert.deepEqual(names(second), ["memory/2026-12-25.md"]);
  const third = await read(root, { budget: 400, since: second.until });
  assert.deepEqual(names(third), ["memory/2026-12-26.md"]);
});

test("links, an absent folder and a clock ahead are safe", async (t) => {
  const outside = workspace(t, [["memory/2026-12-26.md", "secret", 5]]);
  const root = workspace(t, []);
  assert.deepEqual(await read(root), { notes: [], until: null });
  fs.symlinkSync(path.join(outside, "memory"), path.join(root, "memory"));
  assert.deepEqual(await read(root), { notes: [], until: null });
  const linked = workspace(t, [["memory/2026-12-25.md", "own", 5]]);
  fs.symlinkSync(
    path.join(outside, "memory/2026-12-26.md"),
    path.join(linked, "memory/2026-12-26.md"),
  );
  assert.deepEqual(names(await read(linked)), ["memory/2026-12-25.md"]);
  // A change time in the future never moves the cursor past now.
  assert.equal((await read(linked, { now: start + minute })).until, start + minute);
});

test("an empty note moves the cursor and gives no text", async (t) => {
  const root = workspace(t, [["memory/2026-12-26.md", "\n \n", 5]]);
  assert.deepEqual(await read(root), { notes: [], until: start + 5 * minute });
});
