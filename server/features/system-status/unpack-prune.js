import fsp from "node:fs/promises";
import path from "node:path";
import { folderNames, removeEntry } from "./safe-tree.js";

// Bun unpacks a library anew under a new name for every CLI release and never removes
// one (server/lib/unpack-folder.js). A pruned library that is needed again is unpacked
// again.
const MAX_AGE = 30 * 86_400_000;

/** Removes what was neither read nor written for 30 days; never follows a link. */
export async function pruneUnpackFolder(dataDir, { now = Date.now() } = {}) {
  const unused = (stat) =>
    !stat.isDirectory() && now - Math.max(stat.atimeMs, stat.mtimeMs) > MAX_AGE;
  try {
    const folder = path.join(await fsp.realpath(dataDir), "bun-unpack");
    if (!(await fsp.lstat(folder)).isDirectory()) return;
    for (const name of await folderNames(folder))
      try {
        await removeEntry(folder, name, unused);
      } catch {
        // Tried again at the next start.
      }
  } catch {
    // No folder yet, or not one of ours.
  }
}
