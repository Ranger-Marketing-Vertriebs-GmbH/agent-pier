import fs from "node:fs";
import { entryPath, escaped, unlinkedPath } from "../../lib/held-folder.js";

/*
 * Opens a resolved path inside a project folder so that no link on the way is
 * followed, not only at the last name: a process that can change the folder could
 * otherwise swap a parent folder for a link between the path check and the open.
 * Node has no openat, so each platform gets one race-free step:
 * - macOS: O_NOFOLLOW_ANY (macOS 11+) makes the kernel refuse a link in any
 *   component of the lookup itself (ELOOP). It replaces O_NOFOLLOW, which the
 *   kernel refuses next to it.
 * - Linux: the open keeps O_NOFOLLOW, and /proc/self/fd/<fd> names the file the
 *   descriptor really refers to. Unless that is the expected path, the open went
 *   through a link and is refused (ELOOP); a file it created exclusively there is
 *   removed, best effort, and the descriptor is always closed.
 * `file` must be a real path (projectTarget's `real`), which holds no link itself.
 * Without /proc the open is refused rather than unchecked.
 */
const { O_NOFOLLOW, O_CREAT, O_EXCL, O_RDONLY, O_DIRECTORY } = fs.constants;
const created = O_CREAT | O_EXCL;
const O_NOFOLLOW_ANY = fs.constants.O_NOFOLLOW_ANY ?? 0x20000000;
const darwin = process.platform === "darwin";

const flagsFor = (flags) =>
  darwin ? (flags & ~O_NOFOLLOW) | O_NOFOLLOW_ANY : flags | O_NOFOLLOW;

// The path the descriptor refers to, or null when it is not readable.
function openedPath(fd) {
  try {
    return fs.readlinkSync(`/proc/self/fd/${fd}`);
  } catch {
    return null;
  }
}

// Whether the descriptor is the file at `file`. Otherwise a file this call created
// exclusively (O_CREAT|O_EXCL, so never one that existed) is removed, best effort.
function verified(fd, file, flags) {
  if (darwin) return true;
  const opened = openedPath(fd);
  if (opened === file) return true;
  if ((flags & created) === created && opened && !opened.endsWith(" (deleted)"))
    try {
      fs.rmSync(opened, { force: true });
    } catch {}
  return false;
}

/** fs.promises.open below a project folder, never through a link. */
export async function openInside(file, flags, mode) {
  const handle = await fs.promises.open(file, flagsFor(flags), mode);
  if (verified(handle.fd, file, flags)) return handle;
  await handle.close();
  throw escaped();
}

/**
 * Whether `file` still names what `handle` (from openInside) opened. A hard link removed
 * after the open leaves the opened file with one name again, its real one, so the number
 * of names alone does not tell whose file it is.
 */
export async function stillNames(file, handle) {
  // "(deleted)" once the name is gone, also when another file has it by now.
  if (!darwin) return openedPath(handle.fd) === file;
  const [named, opened] = await Promise.all([
    fs.promises.lstat(unlinkedPath(file), { bigint: true }).catch(() => null),
    handle.stat({ bigint: true }),
  ]);
  return Boolean(named) && same(named, opened) && named.nlink === 1n;
}

/** fs.openSync below a project folder, never through a link. */
export function openInsideSync(file, flags, mode) {
  const fd = fs.openSync(file, flagsFor(flags), mode);
  if (verified(fd, file, flags)) return fd;
  fs.closeSync(fd);
  throw escaped();
}

// Whether `file` is a link now; only to name a failed open, never to allow one.
function isLink(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
}

// Opens a folder without following any link. Linux reports a link at the last name
// as ENOTDIR (O_DIRECTORY with O_NOFOLLOW); it is refused as ELOOP, as on macOS.
async function openFolder(folder) {
  try {
    return await openInside(folder, O_RDONLY | O_DIRECTORY);
  } catch (error) {
    if (error.code === "ENOTDIR" && isLink(folder)) throw escaped();
    throw error;
  }
}

const same = (a, b) => a.dev === b.dev && a.ino === b.ino;

// The folder's identity (dev/ino), opened again without following any link.
async function folderIdentity(folder) {
  const handle = await openFolder(folder);
  try {
    return await handle.stat();
  } finally {
    await handle.close();
  }
}

/**
 * Runs `act(at)` on a folder below a project folder, opened without following any
 * link (openInside). `at(name)` resolves to a path naming `name` (without one: the
 * folder itself) in exactly that opened folder, for lstat, readdir, unlink or rmdir:
 * - Linux: `/proc/self/fd/<fd>/<name>`. The kernel resolves the descriptor's link to
 *   the opened folder itself, so a folder on the way swapped for a link after the
 *   open changes nothing: the call still names the entry in the opened folder.
 * - macOS: `at` opens the folder again and returns a path only while it is still the
 *   same folder (dev/ino); after `act` the folder is checked once more. A swap seen by
 *   either check is refused (ELOOP). For a swap between the last check and the call,
 *   the path itself refuses links (`unlinkedPath`, held-folder.js); only a macOS
 *   release without such paths leaves that instant open.
 * A folder that is a link when opened is refused (ELOOP) on both platforms.
 * `folder` must be a real path, `name` a single entry name.
 */
export async function inFolder(folder, act) {
  const handle = await openFolder(folder);
  try {
    if (!darwin) {
      const base = `/proc/self/fd/${handle.fd}`;
      return await act(async (name) => entryPath(base, name));
    }
    const opened = await handle.stat();
    const check = async () => {
      if (!same(await folderIdentity(folder), opened)) throw escaped();
    };
    const result = await act(async (name) => {
      await check();
      return entryPath(unlinkedPath(folder), name);
    });
    await check();
    return result;
  } finally {
    await handle.close();
  }
}

function openFolderSync(folder) {
  try {
    return openInsideSync(folder, O_RDONLY | O_DIRECTORY);
  } catch (error) {
    if (error.code === "ENOTDIR" && isLink(folder)) throw escaped();
    throw error;
  }
}

/**
 * inFolder for synchronous callers: `at(name)` as there, until `close()`; `stat` is of
 * the opened folder.
 */
export function holdFolderSync(folder) {
  const fd = openFolderSync(folder);
  const close = () => fs.closeSync(fd);
  const stat = () => fs.fstatSync(fd, { bigint: true });
  try {
    if (!darwin)
      return { at: (name) => entryPath(`/proc/self/fd/${fd}`, name), stat, close };
    const opened = fs.fstatSync(fd);
    const at = (name) => {
      const again = openFolderSync(folder);
      try {
        if (!same(fs.fstatSync(again), opened)) throw escaped();
      } finally {
        fs.closeSync(again);
      }
      return entryPath(unlinkedPath(folder), name);
    };
    return { at, stat, close };
  } catch (error) {
    close();
    throw error;
  }
}
