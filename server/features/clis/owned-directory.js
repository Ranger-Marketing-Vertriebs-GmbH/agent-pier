// A folder outside a launch's own that a sandbox grant names, such as one in the
// shared temporary folder. Another session may have planted a link there, and a grant
// follows it to wherever it points.
import fs from "node:fs";
import path from "node:path";

const lstat = (file) => {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

// The system's own links (macOS's `/tmp` and `/var`): root's, in a folder only root
// writes. A link anyone else could have made or replaced is refused.
const systemLink = (link, stat) =>
  stat.uid === 0 && (fs.statSync(path.dirname(link)).mode & 0o022) === 0;

/** The real path of `directory`, its missing folders created private. */
function walk(directory) {
  let real = path.parse(directory).root;
  for (const name of directory.slice(real.length).split(path.sep).filter(Boolean)) {
    const next = path.join(real, name);
    let stat = lstat(next);
    if (!stat) {
      fs.mkdirSync(next, { mode: 0o700 });
      stat = fs.lstatSync(next);
    }
    if (stat.isSymbolicLink() && !systemLink(next, stat)) return null;
    real = stat.isSymbolicLink() ? fs.realpathSync(next) : next;
  }
  return real;
}

/**
 * Creates a private folder and returns its real path. Null when it is not a real
 * folder of the user's own that no one else may write, or a link leads to it.
 */
export function ownedDirectory(directory, uid) {
  try {
    const real = walk(path.resolve(directory));
    const stat = real && fs.lstatSync(real);
    return stat?.isDirectory() && stat.uid === uid && !(stat.mode & 0o022) ? real : null;
  } catch {
    return null;
  }
}
