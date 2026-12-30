// The search for coding CLIs also looks into fixed system folders (Homebrew,
// /usr/local/bin). A test that runs what it finds hides the host's own CLIs first, or it
// would start a real one on some machines.
import fs from "node:fs";
import path from "node:path";
import { codingCliIds } from "../../server/features/clis/catalog.js";

/** Lets this process find coding CLIs only below `root`; returns the way back. */
export function hideHostClis(root) {
  const { accessSync } = fs;
  const clis = codingCliIds();
  fs.accessSync = (file, ...rest) => {
    if (
      clis.includes(path.basename(String(file))) &&
      !path.resolve(String(file)).startsWith(root + path.sep)
    )
      throw Object.assign(new Error(`hidden from this test: ${file}`), {
        code: "ENOENT",
      });
    return accessSync(file, ...rest);
  };
  return () => (fs.accessSync = accessSync);
}
