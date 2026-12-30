// A folder outside a launch's own that a sandbox grant names, such as one in the
// shared temporary folder.
import fs from "node:fs";

/** Creates a private folder and returns its real path, or null when it is not ours. */
export function ownedDirectory(directory, uid) {
  try {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const real = fs.realpathSync(directory);
    const stat = fs.statSync(real);
    return stat.isDirectory() && stat.uid === uid ? real : null;
  } catch {
    return null;
  }
}
