import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { spawn as spawnProcess } from "node:child_process";
import { createRpcPeer } from "./mod-rpc.js";
import { MOD_API_VERSION } from "./mod-manifest.js";

const MAX_HOST_REQUESTS = 16;
const MAX_LOG_LINE = 4000;
const MAX_STDIN_BACKLOG = 8 * 1024 * 1024;
// Output lines a mod may log: 200 per second with a burst of 200; the rest is counted.
const LOG_RATE = 200;
const DROPPED_NOTICE_MS = 1000;
const GROUPS = process.platform !== "win32";
const LAUNCHER = fileURLToPath(new URL("./mod-launcher.js", import.meta.url));

const failure = (code, message, status) =>
  Object.assign(new Error(message), status ? { code, status } : { code });

/**
 * Runs each enabled mod as its own Node child process (never inside the server),
 * restarts it with a growing pause and routes JSON-RPC calls to it.
 *
 * A mod is `starting` until it answers the host's `mod.hello` with
 * `{ apiVersion: 1 }`, then `running`. A crash, a failed or mismatching hello and a
 * broken stdin all count as failures: the process group is killed and the mod waits
 * in `backoff`. After `maxFailures` failures in a row it stays `failed` until the
 * next `start`; the counter resets once a run lasted `stableMs`. Each child leads its
 * own process group, led by mod-launcher.js, so a stop, a crash or the death of the
 * server (even SIGKILL) also ends the mod's own children.
 *
 * Requests the mod sends are host API calls and go to `onRequest(modId, method,
 * params)`; one mod may have 16 of them in flight, more get `MOD_BUSY` (429).
 * Events: "status" with `(modId, status)` on every state change.
 */
export class ModSupervisor extends EventEmitter {
  constructor({
    onRequest,
    log,
    flushLog,
    spawn = spawnProcess,
    timers = globalThis,
    now = Date.now,
    backoff = { initialMs: 1000, maxMs: 30000 },
    stableMs = 60000,
    maxFailures = 5,
    env = process.env,
    helloTimeoutMs = 5000,
    stopTimeoutMs = 3000,
  }) {
    super();
    Object.assign(this, {
      onRequest,
      log,
      flushLog,
      spawn,
      timers,
      now,
      backoff,
      stableMs,
    });
    Object.assign(this, { maxFailures, env, helloTimeoutMs, stopTimeoutMs });
    this.mods = new Map();
    this.buckets = new Map();
  }

  entryOf(modId) {
    let entry = this.mods.get(modId);
    if (!entry) {
      entry = {
        state: "stopped",
        since: 0,
        failures: 0,
        wanted: false,
        generation: 0,
        spec: null,
        run: null,
        exiting: Promise.resolve(),
        backoffTimer: null,
        stableTimer: null,
      };
      this.mods.set(modId, entry);
    }
    return entry;
  }

  status(modId) {
    const entry = this.mods.get(modId);
    if (!entry) return { state: "stopped", pid: null, failures: 0, since: 0 };
    return {
      state: entry.state,
      pid: entry.run?.child.pid ?? null,
      failures: entry.failures,
      since: entry.since,
    };
  }

  transition(modId, entry, state) {
    if (entry.state === state) return;
    entry.state = state;
    entry.since = this.now();
    this.emit("status", modId, this.status(modId));
  }

  clearTimers(entry) {
    this.timers.clearTimeout(entry.backoffTimer);
    this.timers.clearTimeout(entry.stableTimer);
    entry.backoffTimer = null;
    entry.stableTimer = null;
  }

  /** Starts the mod, or restarts it on the new spec when it already runs. */
  start(modId, spec) {
    const entry = this.entryOf(modId);
    entry.generation += 1;
    entry.wanted = true;
    entry.spec = spec;
    entry.failures = 0;
    this.clearTimers(entry);
    const previous = entry.run;
    entry.run = null;
    this.transition(modId, entry, "starting");
    if (!previous) return this.launch(modId, entry);
    const generation = entry.generation;
    entry.exiting = this.terminate(previous)
      .then(() => {
        if (entry.generation === generation && entry.wanted) this.launch(modId, entry);
      })
      .catch((error) => {
        // Never an unhandled rejection: the same path as a failed start.
        if (entry.generation !== generation || !entry.wanted) return;
        this.safeLog(modId, `The mod process could not start: ${error?.message}`);
        if (entry.state !== "backoff" && entry.state !== "failed")
          this.noteFailure(modId, entry);
      });
  }

  /** Resolves once the process has exited; no restart follows. */
  stop(modId) {
    const entry = this.mods.get(modId);
    if (!entry) return Promise.resolve();
    entry.generation += 1;
    entry.wanted = false;
    entry.failures = 0;
    this.clearTimers(entry);
    const run = entry.run;
    entry.run = null;
    this.transition(modId, entry, "stopped");
    const waits = [entry.exiting];
    if (run) waits.push(this.terminate(run));
    return Promise.all(waits).then(() => this.flushOutput(modId));
  }

  stopAll() {
    return Promise.all([...this.mods.keys()].map((modId) => this.stop(modId))).then(
      () => undefined,
    );
  }

  call(modId, method, params, timeoutMs = 60000) {
    const entry = this.mods.get(modId);
    if (!entry || entry.state !== "running" || !entry.run) {
      return Promise.reject(
        failure("MOD_NOT_RUNNING", `The mod ${modId} is not running`, 503),
      );
    }
    return entry.run.peer.request(method, params, timeoutMs);
  }

  childEnv(modId, storageDir) {
    const env = {};
    for (const key of ["PATH", "HOME", "LANG", "TZ"]) {
      if (typeof this.env[key] === "string") env[key] = this.env[key];
    }
    return {
      ...env,
      AGENTPIER_MOD_ID: modId,
      AGENTPIER_MOD_STORAGE: storageDir,
      AGENTPIER_MOD_API: String(MOD_API_VERSION),
    };
  }

  // A line in the mod's log: AgentPier's own unless `source` is "mod" (modOutput).
  safeLog(modId, line, source = "agentpier") {
    try {
      this.log?.(modId, String(line).slice(0, MAX_LOG_LINE), source);
    } catch {
      // A failing log sink must not break supervision.
    }
  }

  // A line the mod printed: limited by a token bucket per mod.
  modOutput(modId, line) {
    let bucket = this.buckets.get(modId);
    const at = this.now();
    if (!bucket) {
      bucket = { tokens: LOG_RATE, at, dropped: 0, timer: null };
      this.buckets.set(modId, bucket);
    }
    bucket.tokens = Math.min(
      LOG_RATE,
      bucket.tokens + ((at - bucket.at) * LOG_RATE) / 1000,
    );
    bucket.at = at;
    if (bucket.tokens >= 1) {
      this.reportDropped(modId);
      bucket.tokens -= 1;
      this.safeLog(modId, line, "mod");
      return;
    }
    bucket.dropped += 1;
    if (bucket.timer) return;
    bucket.timer = this.timers.setTimeout(() => {
      bucket.timer = null;
      this.reportDropped(modId);
    }, DROPPED_NOTICE_MS);
    bucket.timer?.unref?.();
  }

  reportDropped(modId) {
    const bucket = this.buckets.get(modId);
    if (!bucket?.dropped) return;
    this.timers.clearTimeout(bucket.timer);
    bucket.timer = null;
    this.safeLog(modId, `${bucket.dropped} lines dropped`);
    bucket.dropped = 0;
  }

  // Writes what is buffered for the mod's log (on stop and exit).
  flushOutput(modId) {
    this.reportDropped(modId);
    try {
      this.flushLog?.(modId);
    } catch {
      // A failing log sink must not break supervision.
    }
  }

  // A throw while wiring up a started process counts as a failed start.
  launch(modId, entry) {
    try {
      this.launchProcess(modId, entry);
    } catch (error) {
      const run = entry.run;
      entry.run = null;
      if (run) {
        run.done = true;
        run.peer?.close();
        this.signal(run, "SIGKILL");
        run.resolveExited?.();
      }
      this.safeLog(modId, `The mod process could not start: ${error.message}`);
      this.noteFailure(modId, entry);
    }
  }

  launchProcess(modId, entry) {
    const { cwd, entry: file, storageDir } = entry.spec;
    let child;
    try {
      child = this.spawn(process.execPath, GROUPS ? [LAUNCHER, file] : [file], {
        cwd,
        env: this.childEnv(modId, storageDir),
        // The launcher's IPC channel is its guard: when the server dies it ends the group.
        stdio: GROUPS ? ["pipe", "pipe", "pipe", "ipc"] : ["pipe", "pipe", "pipe"],
        detached: GROUPS,
        windowsHide: true,
      });
    } catch (error) {
      this.safeLog(modId, `The mod process could not start: ${error.message}`);
      this.noteFailure(modId, entry);
      return;
    }
    const run = { child, peer: null, done: false, inflight: 0 };
    run.exited = new Promise((resolve) => (run.resolveExited = resolve));
    run.peer = createRpcPeer({
      write: (text) => {
        const { stdin } = child;
        if (!stdin?.writable) throw failure("MOD_STOPPED", "The mod input is closed");
        if (stdin.writableLength > MAX_STDIN_BACKLOG)
          throw failure("MOD_BUSY", "The mod does not read its input", 429);
        stdin.write(text);
      },
      onRequest: (method, params) => this.hostRequest(modId, run, method, params),
      onGarbage: (line) => this.modOutput(modId, line),
      timers: this.timers,
    });
    entry.run = run;
    this.attach(modId, entry, run);
    this.hello(modId, entry, run);
  }

  async hostRequest(modId, run, method, params) {
    if (run.inflight >= MAX_HOST_REQUESTS)
      throw failure("MOD_BUSY", "Too many concurrent requests from the mod", 429);
    run.inflight += 1;
    try {
      return await this.onRequest(modId, method, params);
    } finally {
      run.inflight -= 1;
    }
  }

  attach(modId, entry, run) {
    const { child } = run;
    const finish = (code = null, signal = null) => {
      if (run.done) return;
      run.done = true;
      run.peer.close();
      this.signal(run, "SIGKILL"); // a leader's descendants can outlive it
      this.flushStderr(run);
      this.flushOutput(modId);
      run.resolveExited();
      if (entry.run !== run) return; // superseded or stopped
      entry.run = null;
      this.timers.clearTimeout(entry.stableTimer);
      entry.stableTimer = null;
      if (entry.wanted)
        this.noteFailure(modId, entry, signal ? `signal ${signal}` : `code ${code}`);
    };
    child.once("exit", finish);
    child.on("error", (error) => {
      this.safeLog(modId, `Process error: ${error.message}`);
      if (child.pid === undefined) finish();
    });
    child.stdin.on("error", (error) => {
      this.safeLog(modId, `Input error: ${error.message}`);
      run.peer.close(error);
      this.signal(run, "SIGKILL");
    });
    child.stdout.on("error", (error) =>
      this.safeLog(modId, `Output error: ${error.message}`),
    );
    child.stdout.on("data", (chunk) => run.peer.feed(chunk));
    run.stderrText = "";
    run.logStderr = (line) => this.modOutput(modId, line);
    child.stderr.setEncoding("utf8");
    child.stderr.on("error", (error) =>
      this.safeLog(modId, `Error output: ${error.message}`),
    );
    child.stderr.on("data", (text) => {
      run.stderrText += text;
      let newline;
      while ((newline = run.stderrText.indexOf("\n")) !== -1) {
        const line = run.stderrText.slice(0, newline).replace(/\r$/, "");
        run.stderrText = run.stderrText.slice(newline + 1);
        if (line.trim()) run.logStderr(line);
      }
      while (run.stderrText.length >= MAX_LOG_LINE) {
        run.logStderr(run.stderrText.slice(0, MAX_LOG_LINE));
        run.stderrText = run.stderrText.slice(MAX_LOG_LINE);
      }
    });
  }

  flushStderr(run) {
    if (run.stderrText?.trim()) run.logStderr(run.stderrText);
    run.stderrText = "";
  }

  hello(modId, entry, run) {
    run.peer
      .request("mod.hello", { apiVersion: MOD_API_VERSION, modId }, this.helloTimeoutMs)
      .then((result) => {
        if (result?.apiVersion !== MOD_API_VERSION)
          throw failure("MOD_BAD_HELLO", "The mod speaks another API version");
        if (entry.run !== run || run.done) return;
        entry.stableTimer = this.timers.setTimeout(() => {
          entry.stableTimer = null;
          entry.failures = 0;
        }, this.stableMs);
        entry.stableTimer?.unref?.();
        this.transition(modId, entry, "running");
      })
      .catch((error) => {
        if (entry.run !== run || run.done) return;
        this.safeLog(modId, `mod.hello failed: ${error.message}`);
        this.signal(run, "SIGKILL"); // the exit handler counts the failure
      });
  }

  // `exit` says how the process ended ("code 1", "signal SIGKILL"), for the log.
  noteFailure(modId, entry, exit = "an error") {
    entry.failures += 1;
    if (entry.failures >= this.maxFailures) {
      this.safeLog(
        modId,
        `The process exited with ${exit}; failed ${entry.failures} times in a row, it stays stopped until the owner enables it again.`,
      );
      entry.wanted = false;
      this.transition(modId, entry, "failed");
      return;
    }
    const delay = Math.min(
      this.backoff.maxMs,
      this.backoff.initialMs * 2 ** (entry.failures - 1),
    );
    this.safeLog(
      modId,
      `The process exited with ${exit}; restart ${entry.failures} of ${this.maxFailures - 1} in ${delay} ms.`,
    );
    this.transition(modId, entry, "backoff");
    const generation = entry.generation;
    entry.backoffTimer = this.timers.setTimeout(() => {
      entry.backoffTimer = null;
      if (entry.generation !== generation || !entry.wanted) return;
      this.transition(modId, entry, "starting");
      this.launch(modId, entry);
    }, delay);
  }

  signal(run, name) {
    const { pid } = run.child;
    if (!pid) return;
    try {
      if (GROUPS) process.kill(-pid, name);
      else run.child.kill(name);
    } catch {
      // Already gone.
    }
  }

  /** SIGTERM to the process group, SIGKILL after the stop timeout. */
  async terminate(run) {
    run.peer.close();
    if (run.done) return;
    this.signal(run, "SIGTERM");
    const timer = this.timers.setTimeout(
      () => this.signal(run, "SIGKILL"),
      this.stopTimeoutMs,
    );
    await run.exited;
    this.timers.clearTimeout(timer);
  }
}
