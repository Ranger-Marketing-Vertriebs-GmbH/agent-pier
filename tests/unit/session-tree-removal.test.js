// Removing a tree a session may still be changing: modes the session took away are
// repaired, and nothing a link in that tree points at is changed or deleted, also when
// a folder is swapped for a link at the worst moment.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LINKS_REFUSED, openUpFolder } from "../../server/lib/held-folder.js";
import { removeTree, removeTreeSync } from "../../server/lib/remove-tree.js";

const darwin = process.platform === "darwin";
const temporary = (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tree-")));
  const open = (dir) => {
    fs.chmodSync(dir, 0o700);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory()) open(path.join(dir, entry.name));
  };
  t.after(() => {
    t.mock.restoreAll();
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
  fs.writeFileSync(path.join(session, "b", "file"), "x");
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
/** What a program the session left behind does: moves `folder`, leaves a link there. */
const swap = (folder, victim) => {
  fs.renameSync(folder, `${folder}.moved`);
  fs.symlinkSync(victim, folder);
};
/** Runs `act` once, right before the first call of fs[method] that `match`es. */
function before(t, method, match, act) {
  const real = fs[method];
  const state = { done: false };
  t.mock.method(fs, method, (file, ...rest) => {
    if (!state.done && match(String(file))) {
      state.done = true;
      act();
    }
    return real(file, ...rest);
  });
  return state;
}

for (const [name, remove] of [
  ["removeTree", removeTree],
  ["removeTreeSync", async (...args) => removeTreeSync(...args)],
]) {
  test(`${name}: a tree with locked folders and links is removed whole`, async (t) => {
    const { root, session, victim } = tree(t);
    await remove(root, "session");
    assert.equal(fs.existsSync(session), false);
    untouched(victim);
  });

  test(`${name}: a folder swapped for a link before its content goes`, async (t) => {
    const { root, session, victim } = tree(t);
    const b = path.join(session, "b");
    const inside = fs.lstatSync(path.join(b, "file")).ino;
    // Checked and opened already; the swap comes with the unlink of its file.
    const swapped = before(
      t,
      "unlinkSync",
      (file) => fs.lstatSync(file).ino === inside,
      () => swap(b, victim),
    );
    // Writable, so only the path decides.
    fs.chmodSync(victim, 0o700);
    await remove(root, "session").catch(() => {});
    assert.equal(swapped.done, true);
    assert.ok(fs.existsSync(path.join(victim, "file")), "the outside file survives");
    await remove(root, "session");
    assert.equal(fs.existsSync(session), false);
    assert.ok(fs.existsSync(path.join(victim, "file")));
  });

  test(`${name}: a folder swapped for a link before it gets its mode back`, async (t) => {
    const { root, session, victim } = tree(t);
    const b = path.join(session, "b");
    const swapped = before(
      t,
      darwin ? "chmodSync" : "openSync",
      (file) => file.endsWith("/b") && !file.startsWith("/.vol/"),
      () => swap(b, victim),
    );
    await remove(root, "session").catch(() => {});
    assert.equal(swapped.done, true);
    untouched(victim);
    await remove(root, "session");
    assert.equal(fs.existsSync(session), false);
    untouched(victim);
  });

  test(`${name}: a link is removed, not what it names`, async (t) => {
    const { root, session, victim } = tree(t);
    swap(session, victim);
    await remove(root, "session");
    assert.throws(() => fs.lstatSync(session), { code: "ENOENT" });
    untouched(victim);
  });

  test(`${name}: a link on the way from the root is refused`, async (t) => {
    const { root, victim } = tree(t);
    fs.chmodSync(victim, 0o700);
    fs.symlinkSync(victim, path.join(root, "way"));
    await assert.rejects(remove(root, "way/file"), { code: "ELOOP" });
    assert.ok(fs.existsSync(path.join(victim, "file")));
  });

  test(`${name}: the root itself may be reached through a link`, async (t) => {
    const { root, session } = tree(t);
    const alias = `${root}-alias`;
    fs.symlinkSync(root, alias);
    t.after(() => fs.rmSync(alias, { force: true }));
    await remove(alias, "session/a");
    assert.deepEqual(fs.readdirSync(session), ["b"]);
  });

  test(`${name}: names out of the root are refused, nothing there is no error`, async (t) => {
    const { root } = tree(t);
    for (const relative of ["", ".", "..", "a/../b", "/etc"])
      await assert.rejects(remove(root, relative), { code: "ELOOP" }, relative);
    await remove(root, "gone");
    await remove(path.join(root, "gone"), "x");
  });

  test(`${name}: one entry that stays does not keep the others`, async (t) => {
    const { root, session } = tree(t);
    const real = fs.unlinkSync;
    t.mock.method(fs, "unlinkSync", (file) => {
      if (String(file).endsWith("/link"))
        throw Object.assign(Error("no"), { code: "EPERM" });
      return real(file);
    });
    await assert.rejects(remove(root, "session"), { code: "EPERM" });
    assert.deepEqual(fs.readdirSync(session), ["a"]);
    assert.deepEqual(fs.readdirSync(path.join(session, "a")), ["link"]);
  });
}

test("a large removal lets other work run", async (t) => {
  const { root } = tree(t);
  // Work queued like the removal's own turns, so no clock decides.
  let turns = 0;
  let done = false;
  const tick = () => {
    turns++;
    if (!done) setImmediate(tick);
  };
  setImmediate(tick);
  await removeTree(root, "session");
  done = true;
  assert.ok(turns > 1);
});

test("only the folder that was looked at is removed", async (t) => {
  const { root, session, victim } = tree(t);
  const { dev, ino } = fs.lstatSync(session, { bigint: true });
  const expect = { dev: String(dev), ino: String(ino) };
  const replace = () => {
    fs.renameSync(session, `${session}.moved`);
    fs.mkdirSync(session);
    fs.writeFileSync(path.join(session, "keep"), "keep");
  };
  replace();
  await assert.rejects(removeTree(root, "session", { expect }), { code: "ESTALE" });
  assert.throws(() => removeTreeSync(root, "session", { expect }), { code: "ESTALE" });
  assert.deepEqual(fs.readdirSync(session), ["keep"]);
  // Also when it is replaced after the look, before the folder is opened.
  fs.rmSync(session, { recursive: true });
  fs.renameSync(`${session}.moved`, session);
  const real = fs.lstatSync;
  let done = false;
  t.mock.method(fs, "lstatSync", (file, ...rest) => {
    const stat = real(file, ...rest);
    if (!done && String(file).endsWith("/session")) {
      done = true;
      replace();
    }
    return stat;
  });
  await assert.rejects(removeTree(root, "session", { expect }), { code: "ESTALE" });
  assert.deepEqual(fs.readdirSync(session), ["keep"]);
  t.mock.restoreAll();
  await removeTree(root, "session.moved", { expect });
  assert.equal(fs.existsSync(`${session}.moved`), false);
  untouched(victim);
});

test(
  "macOS paths refuse links in the call itself",
  { skip: !darwin && "Linux acts through the opened folder" },
  (t) => {
    // Every macOS release the tests run on has these paths; without them only the
    // checks around each call remain.
    assert.equal(LINKS_REFUSED, true);
    const { session } = tree(t);
    // A release without them repairs a mode through the inode's own path.
    const locked = path.join(session, "a", "locked");
    openUpFolder(locked, fs.lstatSync(locked, { bigint: true }), false);
    assert.equal(fs.statSync(locked).mode & 0o777, 0o700);
  },
);

test("without repair a locked folder keeps its mode and content", async (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores file modes");
  const { root, session } = tree(t);
  fs.mkdirSync(path.join(session, "empty"), { mode: 0o500 });
  await assert.rejects(removeTree(root, "session", { repair: false }), {
    code: "EACCES",
  });
  assert.deepEqual(fs.readdirSync(session), ["a", "b"]);
  assert.equal(fs.statSync(path.join(session, "b")).mode & 0o777, 0o500);
  assert.ok(fs.existsSync(path.join(session, "b", "file")));
  assert.deepEqual(fs.readdirSync(path.join(session, "a")), ["locked"]);
});
