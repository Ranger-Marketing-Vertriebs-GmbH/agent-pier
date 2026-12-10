import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// Relative specifiers of static `import … from`, `import "…"`, `export … from` and of
// `import("…")` with a literal; packages and builtins are not repository files.
const STATIC =
  /(?:^|[\n;])\s*(?:import|export)\s+(?:[^"';]*?\s+from\s+)?["'](\.{1,2}\/[^"']+)["']/g;
const DYNAMIC = /\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

/**
 * The repository files (relative to the repository root, `/`-separated) that `entry`
 * reaches through relative imports, `entry` included. A relative import of a file that
 * does not exist fails the walk, so a moved module cannot drop out of the graph unseen.
 */
export function importGraph(entry) {
  const start = path.resolve(ROOT, entry);
  const seen = new Set();
  const queue = [start];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const source = fs.readFileSync(file, "utf8");
    for (const match of [...source.matchAll(STATIC), ...source.matchAll(DYNAMIC)]) {
      const target = path.resolve(path.dirname(file), match[1]);
      if (!fs.statSync(target, { throwIfNoEntry: false })?.isFile())
        throw new Error(`${path.relative(ROOT, file)} imports missing ${match[1]}`);
      queue.push(target);
    }
  }
  return new Set(
    [...seen].map((file) => path.relative(ROOT, file).split(path.sep).join("/")),
  );
}
