import fs from "node:fs";
import path from "node:path";
import { execFile, spawn as spawnProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { privateFolder, readJSON, writePrivate } from "../../lib/storage.js";
import { chromiumEnvironment, chromiumPipeArgs } from "../assistants/chromium-launch.js";
import { BrowserWindowKeeper } from "../assistants/browser-window-keeper.js";
import { NavigationGuard } from "../assistants/browser-navigation-guard.js";
import { TabDialogs } from "./browser-dialogs.js";
import { TabRequests } from "./browser-requests.js";
import { CdpPipe, socketLike } from "./cdp-pipe.js";

const stopGraceMs = 5000;
const pollMs = 100;
// A cold start (first launch of a fresh browser app: system checks, slow disks) may
// answer the first CDP calls late; the Hermes agent browser allows 30 s as well.
// Ordinary calls keep the pipe's own 5 s afterwards.
const startTimeoutMs = 30000;
const problem = (code) => Object.assign(Error(code), { code });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref?.());
const ended = (child) => child.exitCode !== null || (child.signalCode ?? null) !== null;
// How much of the browser's stderr an exit report keeps: its last lines say why a
// browser ended (a sandbox it may not use, a crash, a missing library).
const stderrLimit = 4096;
// An exit report waits this long at most for the rest of the stderr: a helper
// process may hold the stream open after the browser itself is gone.
const stderrSettleMs = 500;

// The last `stderrLimit` characters `stream` wrote, read as it goes so the browser
// never blocks on a full pipe.
function outputTail(stream) {
  let text = "";
  let done = !stream;
  const finished = new Promise((resolve) => {
    if (done) return resolve();
    stream.setEncoding?.("utf8");
    stream.on("data", (chunk) => {
      text = (text + chunk).slice(-stderrLimit);
    });
    stream.on("error", () => {});
    stream.once("close", resolve);
    stream.once("end", resolve);
  }).then(() => {
    done = true;
  });
  // Neither the stream nor a report waiting for it keeps AgentPier running.
  stream?.unref?.();
  return async () => {
    if (!done) await Promise.race([finished, delay(stderrSettleMs)]);
    return text;
  };
}

// Whether `command` holds `argument` whole: after a space, before a space or the end
// (a profile path may itself contain spaces; `<profile>-other` is another profile).
function hasArgument(command, argument) {
  for (
    let at = command.indexOf(argument);
    at >= 0;
    at = command.indexOf(argument, at + 1)
  ) {
    const end = at + argument.length;
    if (
      (at === 0 || command[at - 1] === " ") &&
      (end === command.length || command[end] === " ")
    )
      return true;
  }
  return false;
}

// The command line of a running process (`ps`), or "" when there is none.
const processCommand = (pid) =>
  new Promise((resolve) =>
    execFile(
      "ps",
      ["-ww", "-o", "command=", "-p", String(pid)],
      { timeout: 2000 },
      (error, stdout) => resolve(error ? "" : String(stdout).trim()),
    ),
  );

/**
 * One session browser's Chromium, which AgentPier starts and owns. CDP runs over
 * `--remote-debugging-pipe` (fds 3 and 4, cdp-pipe.js) only: no TCP debugging port is
 * ever opened, so nothing in a session's shell can connect to the browser. Each
 * launch puts AgentPier's navigation guard on it (browser-navigation-guard.js) before it
 * counts as started; a browser whose guard cannot start or is lost is stopped. The
 * requests of each tab are counted from the guard's sessions (`requests`,
 * browser-requests.js), for the tools' `wait` and `upload`, and so are the dialogs
 * its pages open (`dialogs`, browser-dialogs.js). A
 * visible browser's windows are parked by the window keeper, as agent browsers' are.
 *
 * Files in `directory`: `user-data` (the profile) and `pid.json` (`{ pid, startedAt }`
 * of the running browser). A browser of an earlier AgentPier run that still holds the
 * profile (its pid alive and its command line this browser app on this profile) is
 * ended before the next launch.
 *
 * It stops itself after `idleMs` without `touch()` while nothing `hold()`s it.
 * Events: "started", "stopped" (reason: "idle", "owner", "exit", "guard"), and
 * "exited" with `{ code, signal, stderr, requested }` once a launched browser process
 * has ended: its exit code or signal, the last 4 KB of its stderr (kept in memory,
 * never logged or answered) and whether a stop asked for it. `lastExit` holds the
 * latest such report.
 *
 * `settings()`: `{ executablePath, headless, allowPrivateNetwork }` of the next launch
 * (or a promise of it), or null while AgentPier knows no browser app.
 */
export class BrowserProcess extends EventEmitter {
  constructor({
    directory,
    settings = () => null,
    spawn = spawnProcess,
    kill = (pid, signal) => process.kill(pid, signal),
    lookup,
    platform = process.platform,
    idleMs = 15 * 60_000,
    now = Date.now,
    // The command line of a pid ("" when none); tests answer it.
    commandOf = processCommand,
    keeper = (options) => new BrowserWindowKeeper(null, options),
    graceMs = stopGraceMs,
    startMs = startTimeoutMs,
    callMs = 5000,
  }) {
    super();
    Object.assign(this, {
      directory,
      settings,
      spawn,
      kill,
      lookup,
      platform,
      idleMs,
      now,
      commandOf,
      keeper,
      graceMs,
      startMs,
      callMs,
    });
    this.child = null;
    this.cdp = null;
    this.started = false;
    this.starting = null;
    this.stops = 0;
    this.endings = new Set();
    this.holds = new Set();
    this.lastUse = now();
    this.idleTimer = null;
    this.lastExit = null;
    this.requested = new WeakSet();
  }
  get userData() {
    return path.join(this.directory, "user-data");
  }
  get pidFile() {
    return path.join(this.directory, "pid.json");
  }
  running() {
    return this.started && !!this.cdp && !this.cdp.closed;
  }
  pipe() {
    return this.running() ? this.cdp : null;
  }
  /** The running browser's pipe; launches it first when none runs. */
  start() {
    if (this.running()) return Promise.resolve(this.cdp);
    this.starting ??= this.launch().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }
  async launch() {
    const stops = this.stops;
    const settings = await this.settings();
    if (!settings?.executablePath) throw problem("BROWSER_NO_APP");
    privateFolder(this.directory);
    privateFolder(this.userData);
    await this.endOrphan();
    // A stop meanwhile ends this launch before it has a browser.
    if (this.stops !== stops) throw problem("BROWSER_START_FAILED");
    const headless = settings.headless === true;
    let child;
    try {
      child = this.spawn(
        settings.executablePath,
        chromiumPipeArgs({ userData: this.userData, headless, platform: this.platform }),
        {
          detached: true,
          stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
          env: chromiumEnvironment({
            directory: this.directory,
            platform: this.platform,
          }),
        },
      );
    } catch {
      throw problem("BROWSER_START_FAILED");
    }
    child.on?.("error", () => this.gone(child));
    child.once?.("exit", () => this.gone(child));
    const stderr = outputTail(child.stderr);
    child.once?.("exit", (code, signal) => this.exited(child, { code, signal }, stderr));
    child.unref?.();
    this.child = child;
    const [, , , input, output] = child.stdio || [];
    if (!input || !output || !child.pid) {
      await this.stop();
      throw problem("BROWSER_START_FAILED");
    }
    writePrivate(this.pidFile, { pid: child.pid, startedAt: this.now() });
    // The handshake (guard start) may take startMs per call; the pipe's normal wait
    // applies from the moment the browser counts as started.
    const cdp = new CdpPipe({ input, output, timeoutMs: this.startMs });
    this.cdp = cdp;
    // Before any socket on the pipe: an exit is "exit", not a lost guard.
    cdp.once("close", () => this.gone(child));
    const guard = new NavigationGuard({
      connection: socketLike(cdp),
      allowPrivateNetwork: settings.allowPrivateNetwork === true,
      lookup: this.lookup,
      // No native file dialog: browser_upload answers it (browser-page-actions.js).
      fileChooser: true,
      // A browser without its guard does not go on.
      onLost: () => {
        if (this.child === child) this.stop("guard").catch(() => {});
      },
    });
    this.guard = guard;
    // Counts each tab's requests from the guard's sessions, from the first page on.
    this.requests = new TabRequests(cdp, (sessionId) => guard.tabOf(sessionId));
    // And the dialogs a page opens, which the guard's sessions report.
    this.dialogs = new TabDialogs(cdp, (sessionId) => guard.tabOf(sessionId));
    try {
      await guard.start();
    } catch {
      guard.close();
      if (this.child === child) await this.stop();
      throw problem("BROWSER_START_FAILED");
    }
    if (this.child !== child || this.stops !== stops) {
      guard.close();
      throw problem("BROWSER_START_FAILED");
    }
    cdp.timeoutMs = this.callMs;
    if (!headless) {
      this.windowKeeper = this.keeper({
        connect: async () => socketLike(cdp),
        windows: true,
      });
      this.windowKeeper.start({ fresh: true }).catch(() => {});
    }
    this.started = true;
    this.touch();
    this.emit("started");
    return cdp;
  }
  /** A call used the browser: the idle stop starts over. */
  touch() {
    this.lastUse = this.now();
    this.arm();
  }
  /** Keeps the browser from its idle stop until the returned release is called. */
  hold(reason) {
    const token = { reason };
    this.holds.add(token);
    this.arm();
    return () => {
      if (!this.holds.delete(token)) return;
      this.touch();
    };
  }
  arm() {
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.started || this.holds.size) return;
    const left = Math.max(0, this.lastUse + this.idleMs - this.now());
    this.idleTimer = setTimeout(() => this.idle(), left);
    this.idleTimer.unref?.();
  }
  idle() {
    this.idleTimer = null;
    if (!this.started || this.holds.size) return;
    if (this.now() - this.lastUse < this.idleMs) return this.arm();
    this.stop("idle").catch(() => {});
  }
  async exited(child, { code, signal }, stderr) {
    const report = {
      code: code ?? null,
      signal: signal ?? null,
      stderr: await stderr(),
      requested: this.requested.has(child),
    };
    this.lastExit = report;
    this.emit("exited", report);
  }
  // The browser exited or its pipe closed on its own (a crash, the owner closed it).
  gone(child) {
    if (this.child !== child) return;
    const { started, cdp } = this.release();
    if (!ended(child)) this.ending(child, cdp);
    else {
      cdp?.close();
      this.forgetPid(child.pid);
    }
    if (started) this.emit("stopped", "exit");
  }
  // Drops the running browser's state; answers what it was.
  release() {
    const { started, cdp } = this;
    this.child = null;
    this.cdp = null;
    this.started = false;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.guard?.close();
    this.guard = null;
    this.requests?.close();
    this.requests = null;
    this.dialogs?.close();
    this.dialogs = null;
    this.windowKeeper?.close();
    this.windowKeeper = null;
    return { started, cdp };
  }
  /**
   * Ends the browser and resolves once it is gone; its profile stays. A stop already
   * under way is waited for.
   */
  async stop(reason = "owner") {
    this.stops += 1;
    const child = this.child;
    if (child) {
      this.requested.add(child);
      const { started, cdp } = this.release();
      await this.ending(child, cdp);
      if (started) this.emit("stopped", reason);
    }
    await Promise.all(this.endings);
  }
  ending(child, cdp) {
    const ending = this.end(child, cdp).finally(() => {
      this.endings.delete(ending);
      this.forgetPid(child.pid);
    });
    this.endings.add(ending);
    return ending;
  }
  /**
   * Browser.close over the pipe first; then SIGTERM to the browser alone, SIGKILL to
   * its process group after the grace period, and SIGKILL to the group once it is
   * gone, for a helper that outlived it (as HermesBrowser.end).
   */
  async end(child, cdp) {
    const exited = new Promise((resolve) => {
      if (ended(child)) resolve(true);
      child.once?.("exit", () => resolve(true));
    });
    const within = (ms) => Promise.race([exited, delay(ms).then(() => false)]);
    const send = (pid, signal) => {
      try {
        this.kill(pid, signal);
      } catch {
        /* Gone already. */
      }
    };
    cdp?.send("Browser.close").catch(() => {});
    if (!(await within(this.graceMs))) {
      send(child.pid, "SIGTERM");
      if (!(await within(this.graceMs))) {
        send(-child.pid, "SIGKILL");
        await within(this.graceMs);
      }
    }
    send(-child.pid, "SIGKILL");
    cdp?.close();
  }
  forgetPid(pid) {
    if (readJSON(this.pidFile, null)?.pid !== pid) return;
    fs.rmSync(this.pidFile, { force: true });
  }
  alive(pid) {
    try {
      this.kill(pid, 0);
      return true;
    } catch {
      // ESRCH: gone; EPERM: someone else's process, never ours to end.
      return false;
    }
  }
  /**
   * A browser of an earlier AgentPier run that still holds this profile is ended: the
   * stored pid, when it is alive and its command line is a pipe browser on this very
   * profile (a reused pid of another program is left alone). The profile identifies
   * it, not the executable: a Linux launcher such as /usr/bin/google-chrome execs the
   * real binary (/opt/google/chrome/chrome), and the owner may switch browser apps.
   */
  async endOrphan() {
    let saved = null;
    try {
      saved = readJSON(this.pidFile, null);
    } catch {
      /* A damaged file names no browser. */
    }
    const pid = saved?.pid;
    if (!Number.isSafeInteger(pid) || pid <= 1) {
      fs.rmSync(this.pidFile, { force: true });
      return;
    }
    if (this.alive(pid) && (await this.ours(pid))) {
      const send = (target, signal) => {
        try {
          this.kill(target, signal);
        } catch {
          /* Gone already. */
        }
      };
      send(pid, "SIGTERM");
      const deadline = Date.now() + this.graceMs;
      while (this.alive(pid) && Date.now() < deadline) await delay(pollMs);
      send(-pid, "SIGKILL");
      const last = Date.now() + this.graceMs;
      while (this.alive(pid) && Date.now() < last) await delay(pollMs);
    }
    fs.rmSync(this.pidFile, { force: true });
  }
  async ours(pid) {
    const command = String((await this.commandOf(pid).catch(() => "")) || "");
    return (
      hasArgument(command, "--remote-debugging-pipe") &&
      hasArgument(command, `--user-data-dir=${this.userData}`)
    );
  }
}
