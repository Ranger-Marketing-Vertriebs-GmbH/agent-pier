// Loaded into each test file by check.mjs (`--import file-watch.mjs?file=<url>&out=<path>`).
// Writes to `out`, a JSON line each:
// - `loaded` once the module has run to its end. `--test-force-exit` ends a file when the
//   tests registered so far are done: a file that waits at module level, or leaves there
//   with process.exit(0), would pass without its other tests.
// - `folder` for each folder the file makes directly in /tmp (short socket paths). One
//   ended by a signal or its limit cannot remove them itself.
import fs from "node:fs";
import path from "node:path";
import { registerHooks, syncBuiltinESMExports } from "node:module";

const options = new URL(import.meta.url).searchParams;
const entry = options.get("file");
const out = options.get("out");
const note = (value) => fs.appendFileSync(out, `${JSON.stringify(value)}\n`);
const loaded = "agentpier-canary:loaded";

registerHooks({
  load(url, context, next) {
    const module = next(url, context);
    if (url !== entry) return module;
    return { ...module, source: `${module.source}\n;process.emit("${loaded}");\n` };
  },
});
process.once(loaded, () => note({ loaded: true }));

const make = fs.mkdtempSync;
fs.mkdtempSync = (...args) => {
  const folder = make(...args);
  if (path.dirname(String(folder)) === "/tmp") note({ folder });
  return folder;
};
syncBuiltinESMExports();
