import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { inFolder } from "../assistants/project-open.js";

const execute = promisify(execFile);

/**
 * `native-sessions/` and `requests/` are shared by all sessions. A launch keeps its
 * files there in a folder of its own, `<root>/<id>/`, under the names they had before
 * (`<id>.launch.json`, `<id>.claude`, …), so a sandboxed session is granted that
 * folder and nothing of the other sessions beside it. Launches from before kept
 * the same names directly in `<root>`; they are read there until the session is
 * reloaded.
 */
const launchName = (id) => `${id}.launch.json`;

/** The folder a new launch of `id` writes to. */
export const ownFolder = (root, id) => path.join(root, id);

/** The folder that holds the files of `id`'s current launch: its own, else `root`. */
export function sessionFolder(root, id) {
  const own = ownFolder(root, id);
  return fs.existsSync(path.join(own, launchName(id))) ? own : root;
}

/** The launch file of `id`'s current launch in either place. */
export const launchFile = (root, id) =>
  path.join(sessionFolder(root, id), launchName(id));

/**
 * Whether `file` is a launch file of the shared folder named `rootName`, in a
 * session's own folder or directly in the shared one.
 */
export function isLaunchFile(file, rootName) {
  if (typeof file !== "string" || !path.isAbsolute(file)) return false;
  const name = path.basename(file);
  if (!name.endsWith(".launch.json")) return false;
  const folder = path.dirname(file);
  if (path.basename(folder) === rootName) return true;
  return (
    path.basename(folder) === name.slice(0, -".launch.json".length) &&
    path.basename(path.dirname(folder)) === rootName
  );
}

/**
 * The temporary folder a sandboxed launch may get inside its session's folder
 * (clis/opencode/sandbox.js). Its content is the agent's own, not a record of
 * AgentPier's. Short: a Unix socket's path below it is limited to about 100 bytes.
 */
export const TEMPORARY_PREFIX = "t-";
export const isTemporaryFolder = (name) => /^t-[A-Za-z0-9]{6}$/.test(name);

// Linux opens a folder for its name alone, whatever its mode says.
const O_PATH = 0o10000000;

/*
 * Gives the folder `file` back to its owner without following a link. macOS opens no
 * folder that cannot be read, and Node's lchmod opens it, so `chmod -h` (lchmod(2))
 * does it there; Linux opens exactly that folder and changes what was opened.
 */
async function openUp(file, mode) {
  if (process.platform === "darwin")
    return execute("/bin/chmod", ["-h", "u+rwx", file], { timeout: 5000 });
  const { O_NOFOLLOW, O_DIRECTORY } = fs.constants;
  const handle = await fsp.open(file, O_PATH | O_NOFOLLOW | O_DIRECTORY);
  try {
    await fsp.chmod(`/proc/self/fd/${handle.fd}`, (mode & 0o7777) | 0o700);
  } finally {
    await handle.close();
  }
}

/**
 * Gives the owner back the folders below and including `target` that the agent took
 * its own access away from, which would otherwise stay for good. Every entry is looked
 * at in its parent as opened (inFolder), so nothing outside the tree is changed; an
 * entry that fails is left, and `limit` entries are looked at, at most.
 */
export async function makeRemovable(target, { limit = 200_000 } = {}) {
  // `target` itself takes none of the limit.
  let left = limit + 1;
  const real = await fsp.realpath(path.dirname(target));
  const folders = [];
  const visit = (parent, names) =>
    inFolder(parent, async (at) => {
      for (const name of names ?? (await fsp.readdir(await at()))) {
        if (left <= 0) return;
        left -= 1;
        try {
          const file = await at(name);
          const stat = await fsp.lstat(file);
          if (!stat.isDirectory()) continue;
          if ((stat.mode & 0o700) !== 0o700) await openUp(file, stat.mode);
          folders.push(path.join(parent, name));
        } catch {
          // The others are still repaired.
        }
      }
    });
  await visit(real, [path.basename(target)]);
  while (folders.length && left > 0)
    try {
      await visit(folders.pop());
    } catch {
      // Swapped or unreadable: the others are still repaired.
    }
}

/** Removes a tree a session filled; a link is removed, never followed. */
export async function removeSessionTree(target) {
  try {
    await makeRemovable(target);
  } catch {
    // Gone already, or `rm` reports what stays.
  }
  await fsp.rm(target, { recursive: true, force: true });
}
