import v8 from "node:v8";
import vm from "node:vm";

/**
 * Loaded by scripts/test-runner.mjs into every test file it ends with
 * `--test-force-exit`. process.exit() joins V8's worker threads before it releases the
 * heap. A concurrent compile (baseline or Maglev) whose allocation needs a garbage
 * collection waits for the main thread to run it, and the exiting main thread never
 * does: the file's process then stays after all its tests passed, until the stall
 * watch stops it. A file that ends right after allocating large buffers leaves the
 * heap over its limit in exactly that way.
 *
 * A full collection in the exit handler runs any collection already asked for and
 * leaves the heap far below its limit for the moments until the threads are joined.
 */
v8.setFlagsFromString("--expose-gc");
const collect = vm.runInNewContext("gc");
// Tests see the process as they would without this file.
v8.setFlagsFromString("--no-expose-gc");

process.on("exit", () => collect());
