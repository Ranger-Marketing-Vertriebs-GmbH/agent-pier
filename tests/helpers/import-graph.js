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

// Modules that read the store, the session records, the capability digests, the vault,
// its enrollment or its sockets (plan-rulings.md); none of them may run inside a
// session. The ProxyCommand helper is listed as well: the MCP and the console helper
// never load it, and its own walk leaves out the entry itself.
export const SESSION_FORBIDDEN = [
  "server/features/ssh/ssh-access-store.js",
  "server/features/ssh/ssh-sessions.js",
  "server/features/ssh/ssh-capability.js",
  "server/features/ssh/ssh-catalog.js",
  "server/features/ssh/key-backend.js",
  "server/features/ssh/key-backend-file.js",
  "server/features/ssh/key-backend-vault.js",
  "server/features/ssh/password-backend.js",
  "server/features/ssh/password-backend-vault.js",
  "server/features/ssh/vault-client.js",
  "server/features/ssh/vault-enrollment.js",
  "server/features/ssh/vault-token-client.js",
  "server/features/ssh/vault-fetch.js",
  "server/features/ssh/vault-relay-proxy.js",
];

/** The forbidden modules (SESSION_FORBIDDEN) that the in-session `entry` reaches. */
export function forbiddenReached(entry) {
  const graph = importGraph(entry);
  graph.delete(path.relative(ROOT, path.resolve(ROOT, entry)).split(path.sep).join("/"));
  return SESSION_FORBIDDEN.filter((file) => graph.has(file));
}
