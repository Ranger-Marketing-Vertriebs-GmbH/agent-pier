// The launcher of AgentPier's device bridge. It never updates itself (install.sh
// replaces it) and imports nothing but Node's own modules. It runs the bridge,
// agentpier-device-bridge.mjs beside it, as a child with this process's arguments
// and streams, on the bridge's own Node, node/bin/node beside it (install.sh;
// client/bridge-node.js), or on the Node running the launcher when there is none.
// The child gets that Node by its path at each start, so a self-update of Node
// takes effect at the next start; the launcher itself runs on until it is restarted.
//
// - Any command but `start`: the child's exit code is passed through.
// - `start` is supervised:
//   - exit 75 ("updated, restart me") restarts at once, or after 5 s when the child
//     ran less than 10 s, so a version that exits 75 at once cannot spin;
//   - SIGTERM and SIGINT to the launcher (launchd, systemd, Ctrl-C) are forwarded,
//     and the launcher exits with the child's code: a stop is never a crash;
//   - exit 76 (this home's bridge runs already, a second `start`) is passed
//     through at once: retrying would only be refused again (systemd does not
//     restart it, launchd does after its throttle; client/autostart.js);
//   - another non-zero exit while update.json says `probation` for the hash of the
//     file that ran rolls back: `.old` is renamed over the file (and, when the update
//     swapped Node, node/bin/node.old over node/bin/node), update.json says
//     `{ state: "failed", failed: <hash>, failedNode: <version> }` (naming what was
//     swapped), and after 2 s the old version starts;
//     a death by a crash signal (SIGSEGV, SIGILL, SIGBUS, SIGABRT, SIGTRAP, SIGFPE,
//     SIGSYS: a broken Node) counts the same;
//   - any other failure, or a death by another signal the launcher did not send
//     (SIGKILL, SIGTERM, SIGHUP from outside), restarts after 5 s, at most 5 times
//     in 10 minutes; then the launcher exits 1.
//
// update.json is `{ state: "probation", hash, previous, since, node? }`, `{ state:
// "ok", hash }` or `{ state: "failed", failed?, failedNode? }`; `node` is `{ version,
// previous }` when the update swaps Node too. A probation more than 10 minutes after
// `since` (when the update was swapped in) counts as passed. One that cannot be read
// means "start anyway". A probation whose swap never happened (the file is still
// `previous`, and Node, if named, is still the one node.old links to) becomes `ok`.
// Whenever a probation ends as `ok`, node.old goes: only a rollback needs it. What
// failed or was refused (`failed`, `failedNode`, `nodeRefused`) is kept through
// every state until it is what runs (client/bridge-updater.js `remembered`).
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EXIT_UPDATED = 75;
export const EXIT_RUNNING = 76;
const NAME = "agentpier-device-bridge";
const ROLLBACK_WAIT_MS = 2000;
const CRASH_WAIT_MS = 5000;
const CRASH_LIMIT = 5;
const CRASH_WINDOW_MS = 10 * 60_000;
const QUICK_UPDATE_MS = 10_000;
const CRASH_SIGNALS = new Set([
  "SIGSEGV",
  "SIGILL",
  "SIGBUS",
  "SIGABRT",
  "SIGTRAP",
  "SIGFPE",
  "SIGSYS",
]);

// What update.json `state` remembers, but not what now runs (`hash`, `node`).
function remembered(state, { hash, node } = {}) {
  const kept = {};
  if (typeof state?.failed === "string" && state.failed !== hash)
    kept.failed = state.failed;
  if (typeof state?.failedNode === "string" && state.failedNode !== node)
    kept.failedNode = state.failedNode;
  const refused = state?.nodeRefused;
  if (typeof refused?.version === "string" && refused.version !== node)
    kept.nodeRefused = refused;
  return kept;
}
// A version that ran this long since its swap is kept, connected or not: a probation
// that never passed (AgentPier unreachable) does not hang over it for ever.
export const PROBATION_LIMIT_MS = 10 * 60_000;

/** update.json: the same place as the client's own (client/bridge-home.js). */
export function updateFile(env = process.env) {
  if (env.AGENTPIER_DEVICE_BRIDGE_HOME)
    return path.join(path.resolve(env.AGENTPIER_DEVICE_BRIDGE_HOME), "update.json");
  return path.join(env.HOME || os.homedir(), ".config", NAME, "update.json");
}

function readUpdate(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function writeUpdate(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(value)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, file);
}

// Whether `node` was swapped for a new one: node.old, made as a hard link to the old
// Node before the swap, is another file now.
function nodeSwapped(node) {
  try {
    return fs.statSync(node).ino !== fs.statSync(`${node}.old`).ino;
  } catch {
    return false;
  }
}

function hashOf(file) {
  try {
    return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
}

/**
 * The supervisor of `start`. `run()` runs the child once and resolves `{ code,
 * signal, stopped }` (`stopped`: the launcher was told to stop); `sleep(ms)` resolves
 * early, with true, when the launcher is told to stop meanwhile.
 */
export async function supervise({
  bundle,
  update,
  node = path.join(path.dirname(bundle), "node", "bin", "node"),
  run,
  sleep,
  now = Date.now,
  log = (line) => console.error(`${new Date().toISOString()} ${line}`),
}) {
  const crashes = [];
  const write = (value) => {
    try {
      writeUpdate(update, value);
    } catch (error) {
      log(`Could not write ${update} (${error?.code || "error"}).`);
    }
  };
  // `version`: the Node version that now runs, when known.
  const passed = (hash, state, version) => {
    write({ state: "ok", hash, ...remembered(state, { hash, node: version }) });
    fs.rmSync(`${node}.old`, { force: true });
  };
  // The update on probation that the file about to run, or that just ran, belongs
  // to: `{ hash, bundle, node }` (what it swapped), or null.
  const onProbation = () => {
    const state = readUpdate(update);
    if (state.state !== "probation") return null;
    const hash = hashOf(bundle);
    if (!hash || (hash !== state.hash && hash !== state.previous)) return null;
    const swapped = {
      state,
      hash: state.hash,
      bundle: hash === state.hash && state.hash !== state.previous,
      node:
        typeof state.node?.version === "string" && nodeSwapped(node)
          ? state.node.version
          : null,
    };
    if (!swapped.bundle && !swapped.node) {
      passed(hash, state, state.node?.previous);
      log("The announced update was never swapped in; staying on this version.");
      return null;
    }
    if (Number.isFinite(state.since) && now() - state.since > PROBATION_LIMIT_MS) {
      passed(hash, state, swapped.node ?? state.node?.previous);
      log("The update ran ten minutes; keeping it.");
      return null;
    }
    return swapped;
  };
  // Puts back what the failed update `swapped` replaced; whether all of it came back.
  const rollBack = (swapped) => {
    let restored = true;
    const back = (to, what) => {
      try {
        if (!fs.existsSync(`${to}.old`)) return (restored = false);
        fs.renameSync(`${to}.old`, to);
      } catch (error) {
        restored = false;
        log(`Could not restore the previous ${what} (${error?.code || "error"}).`);
      }
    };
    if (swapped.bundle) back(bundle, "version");
    if (swapped.node) back(node, "Node");
    return restored;
  };
  for (;;) {
    onProbation();
    const began = now();
    const { code, signal, stopped } = await run();
    if (stopped) return code ?? 0;
    if (code === EXIT_UPDATED) {
      if (now() - began < QUICK_UPDATE_MS && (await sleep(CRASH_WAIT_MS))) return 0;
      continue;
    }
    if (code === 0) return 0;
    if (code === EXIT_RUNNING) {
      log("The bridge runs already; this copy ends.");
      return EXIT_RUNNING;
    }
    // A stop or kill from outside is no crash; a broken Node's own signal is.
    const probation = signal && !CRASH_SIGNALS.has(signal) ? null : onProbation();
    if (probation) {
      const restored = rollBack(probation);
      const what =
        [
          probation.bundle && probation.hash.slice(0, 12),
          probation.node && `Node ${probation.node}`,
        ]
          .filter(Boolean)
          .join(" with ") || "";
      log(
        restored
          ? `Update ${what} failed (${signal ?? `exit ${code}`}); back to the previous version.`
          : `Update ${what} failed and the previous version could not be restored; run the install command again.`,
      );
      write({
        ...remembered(probation.state, {
          hash: probation.state.previous,
          node: probation.state.node?.previous,
        }),
        state: "failed",
        ...(probation.bundle && { failed: probation.hash }),
        ...(probation.node && { failedNode: probation.node }),
      });
      if (await sleep(ROLLBACK_WAIT_MS)) return 0;
      continue;
    }
    const at = now();
    while (crashes.length && crashes[0] <= at - CRASH_WINDOW_MS) crashes.shift();
    if (crashes.length >= CRASH_LIMIT) {
      log(`The bridge failed ${CRASH_LIMIT + 1} times in 10 minutes; giving up.`);
      return 1;
    }
    crashes.push(at);
    log(`The bridge ended (${signal ?? `exit ${code}`}); restarting in 5 s.`);
    if (await sleep(CRASH_WAIT_MS)) return 0;
  }
}

/** Runs the launcher with `argv` and resolves its exit code. */
export async function launch(argv, env = process.env) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const bundle = path.join(dir, `${NAME}.mjs`);
  const node = path.join(dir, "node", "bin", "node");
  let child = null;
  let stopping = null;
  const wakers = new Set();
  const stop = (signal) => {
    stopping ??= signal;
    child?.kill(signal);
    for (const wake of wakers) wake(true);
  };
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => stop(signal));
  const run = () =>
    new Promise((resolve) => {
      if (stopping) return resolve({ code: 0, signal: null, stopped: true });
      const runtime = fs.existsSync(node) ? node : process.execPath;
      child = spawn(runtime, [bundle, ...argv], { stdio: "inherit", env });
      child.once("error", (error) => {
        console.error(`Could not start the bridge (${error?.code || "error"}).`);
        resolve({ code: 1, signal: null, stopped: !!stopping });
      });
      child.once("exit", (code, signal) => {
        child = null;
        const status = code ?? 128 + (os.constants.signals[signal] ?? 0);
        resolve({
          code: status,
          signal: code === null ? signal : null,
          stopped: !!stopping,
        });
      });
    });
  if (argv[0] !== "start") return (await run()).code;
  const sleep = (ms) =>
    new Promise((resolve) => {
      if (stopping) return resolve(true);
      const done = (early) => {
        clearTimeout(timer);
        wakers.delete(done);
        resolve(early);
      };
      const timer = setTimeout(() => done(false), ms);
      wakers.add(done);
    });
  return supervise({ bundle, update: updateFile(env), node, run, sleep });
}

const self = fileURLToPath(import.meta.url);
let invoked = false;
try {
  invoked =
    !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(self);
} catch {}
if (invoked) process.exitCode = await launch(process.argv.slice(2));
