/*
 * Paths for a folder another process may be changing. A sandboxed session, or a program
 * it left behind, can swap a folder for a link between a check and the call that relies
 * on it; these paths never lead through such a link.
 * - Linux: `/proc/self/fd/<fd>`, which the kernel resolves to the opened folder itself.
 * - macOS: `/.nofollow/<path>`. The kernel refuses (ELOOP) a link in any component of
 *   the lookup, in every call that takes a path; a call that acts on a link itself
 *   (lstat, unlink) still may. macOS releases without that prefix get the plain path.
 *   (`/.vol/<device>/<inode>` is no way out: the kernel turns it into a path first and
 *   looks that up, so a swap in between is followed.)
 */
import fs from "node:fs";
import path from "node:path";

const darwin = process.platform === "darwin";
const { O_NOFOLLOW, O_DIRECTORY } = fs.constants;
// Linux opens an entry for its name alone, whatever its mode says.
const O_PATH = 0o10000000;

export const escaped = () =>
  Object.assign(new Error("Path left the folder."), { code: "ELOOP" });

// `/tmp` is a link on every macOS: the prefix works when it is refused.
function refusesLinks() {
  if (!darwin) return false;
  try {
    fs.statSync("/.nofollow/tmp");
  } catch (error) {
    return error.code === "ELOOP";
  }
  return false;
}
export const LINKS_REFUSED = refusesLinks();

/** The absolute, link-free path `file` for a call that must not follow a link in it. */
export const unlinkedPath = (file, supported = LINKS_REFUSED) =>
  supported ? `/.nofollow${file}` : file;

/** `name`, one entry's own name, below the folder `base`; `base` without one. */
export function entryPath(base, name = "") {
  if (name.includes("/") || name === "." || name === "..") throw escaped();
  return name ? path.join(base, name) : base;
}

/**
 * Gives the owner access to the folder `file` (a path of an opened folder's `at`),
 * whose lstat is `stat`, never to what a link put in its place names.
 */
export function openUpFolder(file, stat, supported = LINKS_REFUSED) {
  const mode = (Number(stat.mode) & 0o7777) | 0o700;
  // Without the prefix macOS has no call that takes a folder nobody may read and
  // refuses a link: the inode's own path leaves only the kernel's lookup as a window.
  if (darwin)
    return fs.chmodSync(supported ? file : `/.vol/${stat.dev}/${stat.ino}`, mode);
  const fd = fs.openSync(file, O_PATH | O_NOFOLLOW | O_DIRECTORY);
  try {
    fs.chmodSync(`/proc/self/fd/${fd}`, mode);
  } finally {
    fs.closeSync(fd);
  }
}
