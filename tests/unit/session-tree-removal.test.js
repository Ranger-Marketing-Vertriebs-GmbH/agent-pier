// Removing a session's folders repairs modes the session took away, and never changes
// or deletes anything a link in that tree points at.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  makeRemovable,
  removeSessionTree,
} from "../../server/features/sessions/session-own-folder.js";

const temporary = (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tree-")));
  const open = (dir) => {
    fs.chmodSync(dir, 0o700);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory()) open(path.join(dir, entry.name));
  };
  t.after(() => {
    open(root);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
};
/** session/{a/locked (000), b (500)} and a folder outside that must stay as it is. */
function tree(t) {
  const root = temporary(t);
  const session = path.join(root, "session");
  const victim = path.join(root, "victim");
  for (const dir of [path.join(session, "a", "locked"), path.join(session, "b"), victim])
    fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(session, "a", "locked", "file"), "x");
  fs.writeFileSync(path.join(victim, "file"), "keep");
  fs.symlinkSync(victim, path.join(session, "a", "link"));
  fs.chmodSync(path.join(session, "a", "locked"), 0o000);
  fs.chmodSync(path.join(session, "b"), 0o500);
  fs.chmodSync(victim, 0o500);
  return { root, session, victim };
}
const untouched = (victim) => {
  assert.equal(fs.statSync(victim).mode & 0o777, 0o500);
  assert.equal(fs.readFileSync(path.join(victim, "file"), "utf8"), "keep");
};

test("a tree with locked folders and links is removed whole", async (t) => {
  const { session, victim } = tree(t);
  let turns = 0;
  const tick = setInterval(() => turns++, 0);
  await removeSessionTree(session);
  clearInterval(tick);
  assert.equal(fs.existsSync(session), false);
  assert.ok(turns > 0, "the event loop kept running");
  untouched(victim);
});

test("a folder swapped for a link during the repair changes nothing outside", async (t) => {
  const { session, victim } = tree(t);
  const swapped = path.join(session, "b");
  const lstat = fsp.lstat.bind(fsp);
  let done = false;
  t.mock.method(fsp, "lstat", async (file, ...rest) => {
    const stat = await lstat(file, ...rest);
    if (!done && path.basename(String(file)) === "b") {
      done = true;
      fs.chmodSync(swapped, 0o700);
      fs.rmdirSync(swapped);
      fs.symlinkSync(victim, swapped);
    }
    return stat;
  });
  await removeSessionTree(session);
  assert.equal(done, true);
  assert.equal(fs.existsSync(session), false);
  untouched(victim);
});

test("one entry that fails does not end the repair of the others", async (t) => {
  const { session } = tree(t);
  const lstat = fsp.lstat.bind(fsp);
  t.mock.method(fsp, "lstat", async (file, ...rest) => {
    if (path.basename(String(file)) === "b") throw new Error("no");
    return lstat(file, ...rest);
  });
  await makeRemovable(session);
  assert.equal(fs.statSync(path.join(session, "a", "locked")).mode & 0o700, 0o700);
});

test("the repair stops at its entry budget", async (t) => {
  const { session } = tree(t);
  await makeRemovable(session, { limit: 1 });
  assert.equal(fs.statSync(path.join(session, "b")).mode & 0o700, 0o500);
});
