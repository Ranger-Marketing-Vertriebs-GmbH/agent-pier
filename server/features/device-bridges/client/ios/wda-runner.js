import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { closeConnection } from "../../../../lib/socket-errors.js";
import { tcpListeners } from "../../../../lib/tcp-listeners.js";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { bridgeError } from "../../protocol/frames.js";
import { iosHome } from "./created.js";
import { CALL_MS, Runner } from "./wda-client.js";

/*
 * WebDriverAgent on a bridge Mac: one runner per simulator that AgentPier reads or
 * operates, from the prebuilt runner of wda-setup.js.
 *
 * - Started at the first UI operation, `source` or `video` after a boot: the runner
 *   app is installed from the bridge's checked cache (`simctl install`, every start,
 *   so whatever app took its bundle id is replaced) and launched with
 *   `simctl launch --terminate-running-process` and the environment WDA reads,
 *   passed by simctl as SIMCTL_CHILD_*: USE_IP=127.0.0.1 (WDA's HTTP server and
 *   MJPEG broadcaster listen on loopback only; without it they would listen on
 *   every interface), USE_PORT and MJPEG_SERVER_PORT, two free ports of the bridge's
 *   range (47700-47799). This is how Appium starts a preinstalled runner; on
 *   Xcode 26.6 with iOS 26.5 the runner answers /status about 5 s after a cold
 *   launch and 2 s after a warm one. No xcodebuild runs.
 * - Two ports are reserved before the first wait of a start, so two simulators that
 *   start at once never get the same ones, and the runner counts only once its
 *   pid is the listener on its port (`lsof`, `ss`): a WDA that answers there but is
 *   another process is not taken. A runner is used only once its session is open;
 *   a call that comes while it starts waits for that start, for START_WAIT_MS at most:
 *   then it answers DEVICE_SIMULATOR_DRIVER_NOT_READY "starting" and the start goes on.
 * - The runner is not one of the owner's apps: `simulatorApps` does not apply to it,
 *   and nothing AgentPier sends chooses what is installed or launched here (the
 *   requests carry a udid and coordinates only). Its bundle id is refused for
 *   every app request (ios-guards.js), so AgentPier cannot launch it without
 *   USE_IP, replace it or stop it.
 * - WDA has no authentication: while a runner is up, any process of the Mac and a
 *   page in that simulator's own Safari can reach its loopback ports and, for
 *   example, open a session that launches any installed app. A runner therefore
 *   ends after 10 minutes without a UI call, `source` or `video` (IDLE_MS), and
 *   the owner's consent is about what may be put on a simulator (install, push),
 *   not about launching (ios-channels.js).
 * - Another WebDriverAgent already running on the simulator (the owner's Appium)
 *   is never replaced: DEVICE_SIMULATOR_DRIVER_IN_USE.
 * - Its pid, a process of the Mac, is noted in `<config folder>/ios/runners.json`
 *   (`{ runners: [{ udid, pid, port, mjpegPort }] }`). A bridge that starts again
 *   (`reclaim`) ends the runners noted there whose process still runs this
 *   simulator's runner app, and no other process: a runner the owner's Appium
 *   started is left alone.
 * - Before each use the runner is asked /status. One that does not answer, or whose
 *   simulator was shut down and booted again, is ended and started again; a start
 *   is tried twice, then the answer is DEVICE_SIMULATOR_DRIVER_NOT_READY and the
 *   capability says WDA_FAILED until a runner starts. A simulator that is not
 *   booted answers DEVICE_NOT_RUNNING; WDA's own error answers
 *   DEVICE_SIMULATOR_DRIVER_FAILED with its message, and so does a call that
 *   takes too long (detail `timeout`): only a refused or reset connection means
 *   the runner is gone. Text is typed in parts of at most 200 characters, each with
 *   its own time limit (WDA answers once it typed). The lock state and the screen
 *   size are read from WDA when they are needed, not remembered.
 * - Coordinates are screenshot pixels, as on Android; WDA works in points, so they
 *   are divided by the screen's scale (`/wda/screen`).
 * - Shutdown, erase and delete through the bridge end the simulator's runner first,
 *   and so does the bridge's stop.
 */
export const WDA_PORTS = Object.freeze([47700, 47799]);
const START_MS = 60_000;
// How long a screen request waits for a runner that is starting. A first start on
// a new simulator of a slow Mac takes minutes (install, first launch); the request
// then answers DEVICE_SIMULATOR_DRIVER_NOT_READY "starting" well inside its budget
// (protocol/ios-budgets.js), the start goes on, and a later request uses it.
export const START_WAIT_MS = 45_000;
const IDLE_MS = 10 * 60_000;
const IDLE_CHECK_MS = 60_000;
const INSTALL_MS = 120_000;
const LAUNCH_MS = 60_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const firstLine = (text) =>
  String(text ?? "")
    .trim()
    .split("\n")[0]
    .slice(0, 200);

export function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer(closeConnection);
    server.unref();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

const processArgs = (pid) =>
  execFileSync("ps", ["-p", String(pid), "-o", "args="], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
// Every process of the Mac this user may see, `[{ pid, args }]`.
const allProcesses = () =>
  execFileSync("ps", ["-ax", "-o", "pid=,args="], {
    encoding: "utf8",
    maxBuffer: 16 << 20,
    stdio: ["ignore", "pipe", "ignore"],
  })
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), args: match[2] }));

export class WdaRunners {
  // Runners with an open session, by udid; what a start launched and still waits
  // for; the starts; the ports a start chose and does not hold yet.
  #runners = new Map();
  #pending = new Map();
  #starting = new Map();
  #reserved = new Set();
  #streams = new Map();
  #used = new Map();
  #idle = null;
  #stopped = false;
  // Runner pids this bridge ended; one may still be going away.
  #ended = new Set();

  constructor({
    setup,
    simctl,
    tracker,
    home,
    manifest = iosManifest,
    ports = WDA_PORTS,
    startMs = START_MS,
    startWaitMs = START_WAIT_MS,
    callMs = CALL_MS,
    idleMs = IDLE_MS,
    idleCheckMs = IDLE_CHECK_MS,
    ps = processArgs,
    processes = allProcesses,
    listeners = (port) => tcpListeners({ port }),
    log = () => {},
  }) {
    Object.assign(this, {
      setup,
      simctl,
      tracker,
      manifest,
      ports,
      startMs,
      startWaitMs,
      callMs,
      idleMs,
      idleCheckMs,
      ps,
      processes,
      listeners,
      log,
    });
    this.file = path.join(iosHome(home), "runners.json");
  }

  /** The running runner of `udid`, started (or started again) when needed. */
  async runner(udid) {
    if (this.#starting.has(udid)) return this.#starting.get(udid);
    const current = this.#runners.get(udid);
    if (current && (await current.alive())) return current;
    if (this.#starting.has(udid)) return this.#starting.get(udid);
    if (current && this.#runners.get(udid) === current) this.end(udid);
    const start = this.#start(udid).finally(() => this.#starting.delete(udid));
    this.#starting.set(udid, start);
    return start;
  }

  /**
   * Runs `work(runner)`; a runner that goes away meanwhile is ended. A runner still
   * starting after `startWaitMs` answers DEVICE_SIMULATOR_DRIVER_NOT_READY
   * "starting" while its start goes on.
   */
  async use(udid, work) {
    this.#used.set(udid, Date.now());
    const runner = await this.#within(this.runner(udid), this.startWaitMs);
    try {
      return await work(runner);
    } catch (error) {
      if (!error?.gone) throw error;
      this.end(udid);
      throw await this.why(udid);
    } finally {
      this.#used.set(udid, Date.now());
    }
  }

  // `promise`, or DEVICE_SIMULATOR_DRIVER_NOT_READY "starting" after `ms`. The
  // race handles a later rejection of the start, which its next caller hears.
  async #within(promise, ms) {
    let timer;
    const late = new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(bridgeError("DEVICE_SIMULATOR_DRIVER_NOT_READY", "starting")),
        ms,
      );
    });
    try {
      return await Promise.race([promise, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Counts a video of `udid` as use until the returned function is called. */
  streaming(udid) {
    this.#streams.set(udid, (this.#streams.get(udid) ?? 0) + 1);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.#streams.set(udid, this.#streams.get(udid) - 1);
      this.#used.set(udid, Date.now());
    };
  }

  /** Ends the runner of `udid` (its process, if it is still this runner). */
  end(udid) {
    for (const map of [this.#runners, this.#pending]) {
      const entry = map.get(udid);
      map.delete(udid);
      if (entry) this.#release(entry);
    }
    this.#save();
  }

  /** Ends every runner of this bridge at once (its stop, its exit). */
  endAll() {
    this.#stopped = true;
    clearInterval(this.#idle);
    this.#idle = null;
    for (const udid of new Set([...this.#runners.keys(), ...this.#pending.keys()]))
      this.end(udid);
  }

  /** Ends the runners an earlier run of this bridge left (runners.json). */
  reclaim() {
    let noted = [];
    try {
      noted = JSON.parse(fs.readFileSync(this.file, "utf8")).runners;
    } catch {}
    for (const entry of Array.isArray(noted) ? noted : []) this.#kill(entry);
    this.#save();
  }

  // Why a runner of `udid` is not there, from what the simulator is now.
  async why(udid) {
    await this.tracker.refresh().catch(() => {});
    const simulator = this.tracker.get(udid);
    if (!simulator) return bridgeError("DEVICE_SIMULATOR_MISSING");
    if (simulator.state !== "booted") return bridgeError("DEVICE_NOT_RUNNING");
    return bridgeError("DEVICE_SIMULATOR_DRIVER_NOT_READY", "starting");
  }

  async #start(udid) {
    if (this.setup.state() !== "ready") {
      // The first use fetches the runner; until it is there UI calls are not ready.
      if (this.setup.state() === "absent") this.setup.ensure();
      throw bridgeError("DEVICE_SIMULATOR_DRIVER_NOT_READY", this.setup.state());
    }
    const { app, problem } = await this.setup.ensure();
    if (problem) throw bridgeError("DEVICE_SIMULATOR_DRIVER_NOT_READY", "failed");
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        this.#refuseForeign(udid);
        const runner = await this.#launch(udid, app);
        await runner.open();
        this.#check();
        this.#pending.delete(udid);
        this.#runners.set(udid, runner);
        this.#save();
        this.#watchIdle();
        this.setup.runnerStarted();
        return runner;
      } catch (error) {
        // What was launched of it does not stay.
        this.end(udid);
        if (this.#stopped || error?.code === "DEVICE_SIMULATOR_DRIVER_IN_USE")
          throw error;
        const why = await this.why(udid);
        if (why.code !== "DEVICE_SIMULATOR_DRIVER_NOT_READY") throw why;
        this.log(
          `WebDriverAgent did not start on ${udid} (${error?.code || error?.message || "error"}).`,
        );
      }
    }
    this.setup.runnerFailed();
    throw bridgeError("DEVICE_SIMULATOR_DRIVER_NOT_READY", "failed");
  }

  #check() {
    if (this.#stopped) throw bridgeError("DEVICE_SIMULATOR_DRIVER_NOT_READY", "stopped");
  }

  // The runner app's processes on `udid`, `[{ pid, args }]`.
  #runnersOn(udid) {
    let list = [];
    try {
      list = this.processes();
    } catch {}
    return list.filter(({ args }) => this.#runsOn(args, udid));
  }

  #runsOn(args, udid) {
    return (
      args.includes(`/${udid}/data/Containers/Bundle/Application/`) &&
      args.includes(`/${this.manifest.wda.app}/`)
    );
  }

  // Another WebDriverAgent on the simulator (the owner's Appium) is not replaced.
  #refuseForeign(udid) {
    const own = new Set([
      ...[...this.#runners.values(), ...this.#pending.values()].map((entry) => entry.pid),
      ...this.#ended,
    ]);
    if (this.#runnersOn(udid).some(({ pid }) => !own.has(pid)))
      throw bridgeError("DEVICE_SIMULATOR_DRIVER_IN_USE");
  }

  async #launch(udid, app) {
    const [port, mjpegPort] = await this.#freePorts();
    const entry = { udid, pid: null, port, mjpegPort };
    this.#pending.set(udid, entry);
    this.#check();
    const install = await this.simctl.run(["install", udid, app], {
      timeoutMs: INSTALL_MS,
    });
    this.#check();
    if (install.code !== 0) throw new Error(`install: ${firstLine(install.stderr)}`);
    const launched = await this.simctl.run(
      ["launch", "--terminate-running-process", udid, this.manifest.wda.bundleId],
      {
        timeoutMs: LAUNCH_MS,
        env: {
          ...this.simctl.env,
          SIMCTL_CHILD_USE_IP: "127.0.0.1",
          SIMCTL_CHILD_USE_PORT: String(port),
          SIMCTL_CHILD_MJPEG_SERVER_PORT: String(mjpegPort),
        },
      },
    );
    if (launched.code !== 0) throw new Error(`launch: ${firstLine(launched.stderr)}`);
    let pid = Number.parseInt(/:\s*(\d+)\s*$/m.exec(launched.stdout)?.[1] ?? "", 10);
    // simctl did not name it: the runner app's process on this simulator.
    if (!Number.isSafeInteger(pid) || pid <= 1) pid = this.#runnersOn(udid)[0]?.pid;
    if (!Number.isSafeInteger(pid) || pid <= 1) {
      await this.simctl.run(["terminate", udid, this.manifest.wda.bundleId], {
        timeoutMs: LAUNCH_MS,
      });
      throw new Error("launch: no pid");
    }
    entry.pid = pid;
    this.#save();
    this.#check();
    const runner = new Runner({ ...entry, manifest: this.manifest, callMs: this.callMs });
    const end = Date.now() + this.startMs;
    while (Date.now() < end) {
      this.#check();
      if ((await runner.alive()) && this.#listensOn(pid, port)) return runner;
      await sleep(100);
    }
    throw new Error("no answer from /status");
  }

  // Whether `pid` itself listens on loopback `port` (not another WDA that answers).
  #listensOn(pid, port) {
    try {
      return this.listeners(port).some(
        (entry) => entry.pid === pid && entry.address === "127.0.0.1",
      );
    } catch {
      return false;
    }
  }

  // Two free loopback ports of the range that no runner of this bridge holds or
  // reserves; each is reserved before it is probed, so a start beside this one
  // cannot choose it too.
  async #freePorts() {
    const held = new Set(
      [...this.#runners.values(), ...this.#pending.values()].flatMap((entry) => [
        entry.port,
        entry.mjpegPort,
      ]),
    );
    const found = [];
    for (let port = this.ports[0]; port <= this.ports[1] && found.length < 2; port++) {
      if (held.has(port) || this.#reserved.has(port)) continue;
      this.#reserved.add(port);
      if (await portFree(port)) found.push(port);
      else this.#reserved.delete(port);
    }
    if (found.length < 2) {
      for (const port of found) this.#reserved.delete(port);
      throw bridgeError("DEVICE_PORTS_BUSY");
    }
    return found;
  }

  // Ends `entry`'s process and frees its ports.
  #release(entry) {
    this.#kill(entry);
    this.#reserved.delete(entry.port);
    this.#reserved.delete(entry.mjpegPort);
  }

  // Ends runners unused for `idleMs` that stream no video.
  #watchIdle() {
    if (this.#idle) return;
    this.#idle = setInterval(() => {
      const now = Date.now();
      for (const udid of [...this.#runners.keys()])
        if (
          !this.#streams.get(udid) &&
          !this.#starting.has(udid) &&
          now - (this.#used.get(udid) ?? 0) >= this.idleMs
        ) {
          this.log(`WebDriverAgent on ${udid} was not used for a while; it is ended.`);
          this.end(udid);
        }
      if (!this.#runners.size) {
        clearInterval(this.#idle);
        this.#idle = null;
      }
    }, this.idleCheckMs);
    this.#idle.unref?.();
  }

  // Signals `entry`'s process if it still runs this simulator's runner app: a pid
  // that is now another program's is left alone.
  #kill({ udid, pid }) {
    if (!Number.isSafeInteger(pid) || pid <= 1 || typeof udid !== "string") return;
    let args = "";
    try {
      args = this.ps(pid);
    } catch {
      return;
    }
    if (!this.#runsOn(args, udid)) return;
    this.#ended.add(pid);
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }

  // The runners, and what a start launched, for a bridge that starts again.
  #save() {
    const runners = [...this.#runners.values(), ...this.#pending.values()]
      .filter((entry) => entry.pid)
      .map(({ udid, pid, port, mjpegPort }) => ({ udid, pid, port, mjpegPort }));
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file, `${JSON.stringify({ runners })}\n`, { mode: 0o600 });
    } catch {}
  }
}
