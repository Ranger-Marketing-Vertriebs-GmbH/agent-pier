/*
 * Deleting a tree that a session, sandboxed or not, may still be changing. Node's
 * fs.promises.rm works by path: a program the session left behind can swap a folder for
 * a link between the look at it and the deletion of its content, and what lies behind
 * the link goes. Here every folder is opened without following any link (openInsideSync)
 * and every look, chmod, unlink and rmdir names its entry in that opened folder
 * (held-folder.js). A link itself is removed, never what it names.
 */
import fs from "node:fs";
import path from "node:path";
import { holdFolderSync } from "../features/assistants/project-open.js";
import { escaped, openUpFolder } from "./held-folder.js";

// So many entries are handled before the event loop gets a turn (removeTree).
const TURN = 256;

// A record may hold a rounded number: an inode above 2^53 is then compared as rounded.
const same = (found, wanted) =>
  typeof wanted === "number"
    ? Number(found) === wanted
    : String(found) === String(wanted);

/** Refuses (ESTALE) any other folder than the one `expect` ({ dev, ino }) names. */
function confirm(stat, expect) {
  if (!expect) return;
  if (same(stat.dev, expect.dev) && same(stat.ino, expect.ino)) return;
  throw Object.assign(new Error("Another folder took its place."), { code: "ESTALE" });
}

/** Runs `act` on `folder` as opened. */
function within(folder, act) {
  const held = holdFolderSync(folder);
  try {
    return act(held);
  } finally {
    held.close();
  }
}

/**
 * Looks at one entry of a held folder: a file or link is unlinked, a folder is given
 * back to its owner (`repair`), who may have lost access to it to the session. True for
 * a folder.
 */
function takeEntry(held, name, repair, expect) {
  const file = held.at(name);
  const stat = fs.lstatSync(file, { bigint: true });
  confirm(stat, expect);
  if (!stat.isDirectory()) {
    fs.unlinkSync(file);
    return false;
  }
  if ((Number(stat.mode) & 0o700) === 0o700) return true;
  if (repair) {
    openUpFolder(file, stat);
    return true;
  }
  // Nothing in a locked folder can go, so nothing below it does either.
  try {
    fs.rmdirSync(file);
  } catch {
    throw Object.assign(new Error("The folder is locked."), { code: "EACCES" });
  }
  return false;
}

function* emptyAndRemove(parent, name, attempt, repair, expect) {
  const folder = path.join(parent, name);
  const folders = [];
  const held = holdFolderSync(folder);
  try {
    confirm(held.stat(), expect);
    let handled = 0;
    for (const child of fs.readdirSync(held.at())) {
      if (++handled % TURN === 0) yield;
      attempt(() => takeEntry(held, child, repair) && folders.push(child));
    }
  } finally {
    held.close();
  }
  for (const child of folders) {
    yield;
    try {
      yield* emptyAndRemove(folder, child, attempt, repair);
    } catch (error) {
      attempt(() => {
        throw error;
      });
    }
  }
  // Fails on a link (ENOTDIR) and on a folder something was left in (ENOTEMPTY).
  within(parent, (at) => fs.rmdirSync(at.at(name)));
}

// What a program still changing the tree causes; the next pass finds the new state.
const CHANGED = new Set(["ELOOP", "ENOTDIR", "ENOTEMPTY"]);
const PASSES = 3;

function* removal(root, relative, { repair = true, expect } = {}) {
  const names = relative.split(path.sep);
  if (names.some((name) => !name || name === "." || name === "..")) throw escaped();
  let failure = null;
  for (let pass = 0; pass < PASSES; pass++) {
    failure = yield* removalPass(root, [...names], repair, expect);
    if (!CHANGED.has(failure?.code)) break;
  }
  if (failure) throw failure;
}

function* removalPass(root, names, repair, expect) {
  let failure = null;
  // One entry that stays does not keep the others; the first reason is reported.
  const attempt = (act) => {
    try {
      act();
    } catch (error) {
      if (error.code !== "ENOENT") failure ??= error;
    }
  };
  try {
    const name = names.pop();
    const parent = path.join(fs.realpathSync(root), ...names);
    if (within(parent, (held) => takeEntry(held, name, repair, expect)))
      yield* emptyAndRemove(parent, name, attempt, repair, expect);
  } catch (error) {
    attempt(() => {
      throw error;
    });
  }
  return failure;
}

/**
 * Removes `relative` below `root`, whatever it is; nothing there is no error. `root` is
 * a folder no session can replace (it may itself be reached through a link); a link on
 * the way from there ends the removal with ELOOP. Folders the owner may not write are
 * opened up first, unless `repair` is false: they then stay with their content (EACCES).
 * `expect` ({ dev, ino }): only that folder is removed; another one in its place stays
 * (ESTALE).
 */
export function removeTreeSync(root, relative, options) {
  for (const turn of removal(root, relative, options)) void turn;
}

/** The same for a tree of any size: other work gets its turn in between. */
export async function removeTree(root, relative, options) {
  for (const turn of removal(root, relative, options)) {
    void turn;
    await new Promise(setImmediate);
  }
}
