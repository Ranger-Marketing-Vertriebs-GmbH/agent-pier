/*
 * nono resolves the path of a grant when it starts, links included. A sandboxed session
 * may write the folders it is granted, on macOS the folder itself too: it could move
 * such a folder away and leave a link in its place, and the next launch that is granted
 * the same path would get whatever the link names. Two steps close that:
 * - `checkGrantRoots` refuses a launch whose own folders are not what AgentPier made;
 * - `pinnedProfile` keeps every session from replacing a folder it is granted, so
 *   nothing it is granted itself changes between that check and nono's own look at the
 *   path. (nono's group `unlink_protection` lifts the first of its two rules, for the
 *   folder itself; no link can take its place even so.) Linux needs no pin for that: Landlock asks for write access to the folder
 *   above. A session granted a folder ABOVE one of these (its working directory holds
 *   another session's, or its profile makes the temporary folder writable) can still
 *   replace it after the check: only its own launch pins its folders.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { privateFolder, writePrivateText } from "../../lib/storage.js";
import { validId } from "../sessions/session-validation.js";
import { cliDriver } from "../clis/drivers.js";
import { codingCliIds } from "../clis/catalog.js";
import { mergeGrants } from "./sandbox-grants.js";
import { sandboxRefusal } from "./sandbox-refusal.js";

const writable = (grant) => ["allow", "write", "socket-dir-bind"].includes(grant.access);
const inside = (file, folder) => file.startsWith(folder + path.sep);
const refused = () => sandboxRefusal(serverMessages.sessions.sandboxFolderReplaced, 409);

/** Whether every step from `root` down to `relative` is the user's own, no link. */
function unlinked(root, relative, uid) {
  let current = root;
  const names = relative.split(path.sep);
  for (const [index, name] of names.entries()) {
    current = path.join(current, name);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return true; // nono grants nothing behind a missing path.
    if (stat.isSymbolicLink() || (uid !== undefined && stat.uid !== uid)) return false;
    if (index < names.length - 1 && !stat.isDirectory()) return false;
  }
  return true;
}

/**
 * The launch's grants, checked right before nono gets them. A writable grant below the
 * data directory must reach its folder without a link (the data directory itself may be
 * one), and so must the working directory, whose path was resolved when the session was
 * created. A grant inside a folder the launch may write already is left out: it adds
 * nothing, and a link the session put there would decide what it opens.
 */
export function checkGrantRoots(
  grants = [],
  { dataDir, cwd, uid = process.getuid?.() } = {},
) {
  const real = fs.realpathSync(dataDir);
  const roots = [...new Set([path.resolve(dataDir), real])];
  const merged = mergeGrants(grants);
  for (const grant of merged.filter(writable)) {
    const file = path.resolve(grant.path);
    const root = roots.find((entry) => inside(file, entry));
    if (root && !unlinked(real, path.relative(root, file), uid)) throw refused();
  }
  if (cwd && fs.realpathSync(cwd) !== path.resolve(cwd)) throw refused();
  const open = merged
    .filter((grant) => grant.access === "allow")
    .map((grant) => path.resolve(grant.path));
  return merged.filter(
    (grant) =>
      !["allow", "read", "write"].includes(grant.access) ||
      !open.some((folder) => inside(path.resolve(grant.path), folder)),
  );
}

/** The path the kernel knows `file` by; of a missing one, its nearest folder decides. */
function kernelPath(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    const parent = path.dirname(file);
    return parent === file ? file : path.join(kernelPath(parent), path.basename(file));
  }
}

/**
 * The folders no session may move, replace or remove: those the launch may write, its
 * working directory, and every folder above them. The folders a CLI binds its sockets in
 * are shared by all its sessions, so a session of any CLI leaves them in place.
 */
export function pinnedPaths(grants, { cwd, env = {}, uid = process.getuid?.() ?? 0 }) {
  const paths = new Set();
  const pin = (file) => {
    for (let at = file; at !== path.dirname(at); at = path.dirname(at)) paths.add(at);
  };
  for (const grant of grants.filter(writable)) pin(kernelPath(path.resolve(grant.path)));
  if (cwd) pin(kernelPath(path.resolve(cwd)));
  for (const id of codingCliIds())
    for (const source of [{}, process.env, env])
      for (const folder of cliDriver(id).socketDirectories?.(source, uid) ?? [])
        pin(kernelPath(folder));
  return [...paths].sort();
}

const seatbelt = (file) => `(literal "${file.replace(/[\\"]/g, "\\$&")}")`;

const profileFolder = (dataDir) => path.join(dataDir, "sandbox-profiles");
const profileFile = (dataDir, id) =>
  path.join(profileFolder(dataDir), `${validId(id)}.json`);

/**
 * Writes the profile of one launch: the chosen one, extended by the rules that keep
 * `pinned` in place. Where the server removes such a folder to make it anew (a reload,
 * with a program of the old session still running), no link can take the empty place
 * either. No session is granted the folder it lies in, which matters twice: nono looks
 * for the chosen profile beside this file first. Returns its path.
 */
export function pinnedProfile({ dataDir, id, profile, pinned }) {
  const file = profileFile(dataDir, id);
  privateFolder(profileFolder(dataDir));
  const names = pinned.map(seatbelt).join(" ");
  writePrivateText(
    file,
    JSON.stringify({
      extends: profile,
      meta: { name: "agentpier-session", version: "1" },
      unsafe_macos_seatbelt_rules: [
        `(deny file-write-unlink ${names})`,
        `(deny file-write-create (require-all (require-any ${names}) (vnode-type SYMLINK)))`,
      ],
    }) + os.EOL,
  );
  return file;
}

/** Removes the profile of a session that is gone. */
export function discardPinnedProfile(dataDir, id) {
  fs.rmSync(profileFile(dataDir, id), { force: true });
}
