import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { iosHome } from "./created.js";
import { IphoneRunner, LOCK_CACHE_MS } from "./iphone-driver.js";
import { APPIUM_PORT, foreignDriver, runnerApps } from "./iphone-runner-apps.js";
import { CALL_MS } from "./wda-client.js";
import { START_WAIT_MS, WDA_PORTS } from "./wda-runner.js";
import { startXcodebuild } from "./xcodebuild-run.js";

/*
 * WebDriverAgent on the real iPhones of a bridge Mac: one runner per phone that
 * AgentPier reads or operates, from the build of wda-device-build.js.
 *
 * - Started at the first UI operation, `source`, `screenshot` or `video`, in this
 *   order: the phone must be ready and on USB (a network phone answers
 *   DEVICE_IPHONE_SCREEN_NEEDS_USB: no way to reach its WDA from the Mac alone was
 *   verified), unlocked (devicectl `lockState`: never started while it asks for
 *   its passcode, DEVICE_LOCKED), the build there (built first, with this phone
 *   as the destination; no team is DEVICE_IPHONE_NEEDS_SIGNING), nothing else
 *   driving its UI (DEVICE_IPHONE_DRIVER_IN_USE: no other XCTest runner process,
 *   nothing on WDA's port 47701 or Appium's 8100; the owner's own WDA or UI tests
 *   are never used or stopped, and a second test session might end them), then
 *   `xcodebuild test-without-building -xctestrun <build> -destination id=<udid>
 *   -resultBundlePath <run folder> -derivedDataPath <run folder>` with TEST_RUNNER_USE_IP=127.0.0.1 (WDA and
 *   its MJPEG broadcaster listen on the phone's loopback only, so nobody on its
 *   network reaches them), TEST_RUNNER_USE_PORT 47701, TEST_RUNNER_MJPEG_SERVER_PORT
 *   47702 and TEST_RUNNER_WDA_PRODUCT_BUNDLE_IDENTIFIER (the runner's bundle id,
 *   which WDA names in /status). A plain devicectl launch does not work: the
 *   runner needs Xcode's test session. That xcodebuild, a process of the Mac, is
 *   the runner's lifetime: ending it ends WDA on the phone within seconds. It
 *   installs the runner from the build each time.
 * - Two usbmux forwards (usbmux.js) on the Mac's 127.0.0.1 reach the phone's two
 *   ports; the stage-2 Runner (wda-client.js) talks to them. The runner counts once
 *   /status names our runner bundle and its session is open. A start that takes
 *   longer than START_WAIT_MS answers DEVICE_IPHONE_DRIVER_NOT_READY "starting"
 *   while it goes on.
 * - A session that fails because the profile lacks this phone builds again once
 *   with it registered (`ensure({ register: true })`); iOS still enabling UI
 *   automation (a first run) is tried once more, then DEVICE_IPHONE_DRIVER_NOT_READY
 *   "automation"; a developer the phone does not trust yet is
 *   DEVICE_IPHONE_DRIVER_NOT_READY "trust" (Settings › General › VPN & Device
 *   Management). If the runner ever shows in front, home is pressed once.
 * - Locked: tap, swipe, type, `source` and `screenshot` answer DEVICE_LOCKED while
 *   WDA says the screen is locked (asked at most every LOCK_CACHE_MS); `key
 *   homescreen` tries /wda/unlock, which helps only a phone without a passcode
 *   (the passcode is the owner's alone). After the owner unlocks, the next call
 *   works. Keys: homescreen, volumeUp, volumeDown; lock (the side button) never.
 * - A phone unplugged ends its runner record and forwards at once (`listChanged`
 *   from the tracker; usbmuxd closes the forwarded sockets, so calls under way end
 *   with DEVICE_IPHONE_DISCONNECTED rather than at their budget). The runner
 *   starts again at the next use once the phone is back.
 * - A runner ends after 10 minutes without a UI call, `source` or `video`.
 * - The xcodebuild pid is noted in `<config folder>/ios/iphone-runners.json`
 *   (`{ runners: [{ udid, pid, xctestrun }] }`): a bridge that starts again
 *   (`reclaim`) ends those whose command line is still our test session of our
 *   build, and no other process. The runner bundles installed on each phone are
 *   noted in `iphone-installed.json`; `forget(udid)` stops a start under way at
 *   its next step, ends the runner and removes them (devicectl `uninstall app`),
 *   nothing else on the phone.
 */
export const DEVICE_PORT = 47701;
export const DEVICE_MJPEG_PORT = 47702;
const START_MS = 60_000;
const IDLE_MS = 10 * 60_000;
const IDLE_CHECK_MS = 60_000;
// How long a phone's WDA takes to go away after our xcodebuild ended (about 2 s).
const SETTLE_MS = 6000;
// What `forget` (its budget is IPHONE_REQUEST_BUDGET_MS.forget, 180 s) spends at
// most waiting for a start under way, and on uninstalling altogether.
const FORGET_START_MS = 90_000;
const FORGET_UNINSTALL_MS = 60_000;
// The test session's words for why it did not start, first match wins.
const SESSION_FAILURES = [
  [/Timed out while enabling automation mode/i, "automation"],
  [
    /provisioning profile|0xe8008012|doesn't include (?:the|this) (?:currently selected )?device/i,
    "profile",
  ],
  [/explicitly trusted|untrusted developer|invalid code signature|0xe8008015/i, "trust"],
  [/device is locked|passcode|0xe80000e2/i, "locked"],
  [
    /Lost connection|Unable to find a destination|device .*not (?:available|connected)/i,
    "gone",
  ],
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const notReady = (detail) => bridgeError("DEVICE_IPHONE_DRIVER_NOT_READY", detail);

/** Why the test session of `text` ended, or "failed". */
export function sessionFailure(text) {
  for (const [pattern, reason] of SESSION_FAILURES) if (pattern.test(text)) return reason;
  return "failed";
}

// A phone's state as a refusal, for one that is not ready.
const PHONE_STATES = {
  disconnected: "DEVICE_IPHONE_DISCONNECTED",
  unpaired: "DEVICE_IPHONE_UNPAIRED",
  "developer-mode-off": "DEVICE_IPHONE_DEVELOPER_MODE_OFF",
  preparing: "DEVICE_IPHONE_PREPARING",
  "os-too-old": "DEVICE_IPHONE_OS_TOO_OLD",
};

const processArgs = (pid) =>
  execFileSync("ps", ["-p", String(pid), "-o", "args="], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });

export class IphoneRunners {
  #runners = new Map();
  #pending = new Map();
  #starting = new Map();
  #streams = new Map();
  #used = new Map();
  // Calls under way on each phone's runner.
  #busy = new Map();
  // When this bridge last ended a runner per phone: its WDA may still be going.
  #ended = new Map();
  #idle = null;
  #stopped = false;
  // Phones the owner is forgetting: no start of theirs may go on.
  #forgotten = new Set();

  constructor({
    build,
    devicectl,
    usbmux,
    tracker,
    home,
    xcodeEnv,
    manifest = iosManifest,
    ports = WDA_PORTS,
    startMs = START_MS,
    startWaitMs = START_WAIT_MS,
    callMs = CALL_MS,
    idleMs = IDLE_MS,
    idleCheckMs = IDLE_CHECK_MS,
    lockCacheMs = LOCK_CACHE_MS,
    settleMs = SETTLE_MS,
    forgetStartMs = FORGET_START_MS,
    forgetUninstallMs = FORGET_UNINSTALL_MS,
    ps = processArgs,
    spawn,
    log = () => {},
  }) {
    Object.assign(this, {
      build,
      devicectl,
      usbmux,
      tracker,
      home,
      xcodeEnv,
      manifest,
      ports,
      startMs,
      startWaitMs,
      callMs,
      idleMs,
      idleCheckMs,
      lockCacheMs,
      settleMs,
      forgetStartMs,
      forgetUninstallMs,
      ps,
      spawn,
      log,
    });
    this.file = path.join(iosHome(home), "iphone-runners.json");
    this.apps = runnerApps({
      file: path.join(iosHome(home), "iphone-installed.json"),
      devicectl,
      log,
    });
    this.runRoot = path.join(home.cache, "iphone-run");
  }

  /** The running runner of `udid` with an open session, or null (never starts one). */
  running(udid) {
    return this.#runners.get(udid) ?? null;
  }

  /** The runner of `udid`, started (or started again) when needed. */
  async runner(udid) {
    if (this.#starting.has(udid)) return this.#starting.get(udid);
    const current = this.#runners.get(udid);
    // WDA serves one route at a time: while a call of ours is under way (a tree
    // takes 5 to 15 s) a /status probe would only wait behind it.
    if (current && this.#busy.get(udid)) return current;
    if (current && (await current.alive())) return current;
    if (this.#starting.has(udid)) return this.#starting.get(udid);
    if (current && this.#runners.get(udid) === current) this.end(udid);
    const start = this.#start(udid).finally(() => this.#starting.delete(udid));
    this.#starting.set(udid, start);
    return start;
  }

  /** Runs `work(runner)`; a runner that goes away meanwhile is ended. */
  async use(udid, work) {
    this.#used.set(udid, Date.now());
    const runner = await this.#within(this.runner(udid), this.startWaitMs);
    this.#busy.set(udid, (this.#busy.get(udid) ?? 0) + 1);
    try {
      return await work(runner);
    } catch (error) {
      if (!error?.gone) throw error;
      this.end(udid);
      throw await this.why(udid);
    } finally {
      this.#busy.set(udid, this.#busy.get(udid) - 1);
      this.#used.set(udid, Date.now());
    }
  }

  async #within(promise, ms) {
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(notReady("starting")), ms);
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

  /** Why a runner of `udid` is not there, from what the phone is now. */
  async why(udid) {
    await this.tracker.refresh().catch(() => {});
    const phone = this.tracker.get(udid);
    if (!phone) return bridgeError("DEVICE_IPHONE_DISCONNECTED");
    if (PHONE_STATES[phone.state]) return bridgeError(PHONE_STATES[phone.state]);
    if (phone.transport !== "usb") return bridgeError("DEVICE_IPHONE_SCREEN_NEEDS_USB");
    return notReady("starting");
  }

  /** Ends the runner of `udid`: its test session and forwards. */
  end(udid) {
    let ended = false;
    for (const map of [this.#runners, this.#pending]) {
      const entry = map.get(udid);
      map.delete(udid);
      if (entry) {
        ended = true;
        this.#release(entry);
      }
    }
    if (ended) this.#ended.set(udid, Date.now());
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

  /** The tracker's new list: a runner whose phone left USB or readiness ends now. */
  listChanged(list) {
    for (const udid of new Set([...this.#runners.keys(), ...this.#pending.keys()])) {
      const phone = list.find((entry) => entry.udid === udid);
      if (phone?.state === "ready" && phone.transport === "usb") continue;
      this.log(`iPhone ${udid} is no longer reachable by USB; its WebDriverAgent ended.`);
      this.end(udid);
    }
  }

  /** Ends the test sessions an earlier run of this bridge left (iphone-runners.json). */
  reclaim() {
    let noted = [];
    try {
      noted = JSON.parse(fs.readFileSync(this.file, "utf8")).runners;
    } catch {}
    for (const entry of Array.isArray(noted) ? noted : []) {
      if (this.#kill(entry)) this.#ended.set(entry.udid, Date.now());
    }
    this.#save();
    fs.rmSync(this.runRoot, { recursive: true, force: true });
  }

  /**
   * The owner forgot phone `udid` (or unpaired this bridge): its runner ends and
   * AgentPier's runner apps leave the phone when it is connected. `{ removed }`.
   */
  async forget(udid) {
    this.#forgotten.add(udid);
    const start = this.#starting.get(udid);
    // The mark stays until a start under way settled: it stops at its next step
    // (after a build, which cannot be cut short) and launches nothing.
    const settled = (start ?? Promise.resolve()).catch(() => {});
    settled.then(() => this.#forgotten.delete(udid));
    let timer;
    await Promise.race([
      settled,
      new Promise((resolve) => (timer = setTimeout(resolve, this.forgetStartMs))),
    ]);
    clearTimeout(timer);
    this.end(udid);
    await this.tracker.refresh().catch(() => {});
    const phone = this.tracker.get(udid);
    if (!phone || phone.state === "disconnected") return { removed: false };
    const current = this.build.built()?.runnerId;
    const removed = await this.apps.remove(udid, current ? [current] : [], {
      totalMs: this.forgetUninstallMs,
    });
    return { removed };
  }

  async #start(udid) {
    this.#check(udid);
    const phone = await this.#ready(udid);
    if (phone.transport !== "usb") throw bridgeError("DEVICE_IPHONE_SCREEN_NEEDS_USB");
    await this.devicectl.checkUnlocked(udid);
    let product = await this.#product({ udid });
    let registered = false;
    let retried = false;
    for (;;) {
      this.#check(udid);
      try {
        const runner = await this.#launch(udid, product);
        this.#pending.delete(udid);
        this.#runners.set(udid, runner);
        this.#save();
        this.#watchIdle();
        return runner;
      } catch (error) {
        this.end(udid);
        this.#check(udid);
        const reason = error?.reason;
        if (reason === "profile" && !registered) {
          registered = true;
          this.log(
            `The runner's profile lacks iPhone ${udid}; it is built again for it.`,
          );
          product = await this.#product({ udid, register: true });
          continue;
        }
        if (reason === "automation" && !retried) {
          retried = true;
          continue;
        }
        if (reason === "gone") throw await this.why(udid);
        if (reason === "locked") throw bridgeError("DEVICE_LOCKED");
        if (reason) {
          this.log(`WebDriverAgent did not start on iPhone ${udid} (${reason}).`);
          throw reason === "profile"
            ? bridgeError("DEVICE_IPHONE_DRIVER_FAILED", "profile")
            : notReady(reason);
        }
        throw error;
      }
    }
  }

  // The phone as the tracker lists it, read again once when it is not ready.
  async #ready(udid) {
    let phone = this.tracker.get(udid);
    if (phone?.state !== "ready") {
      await this.tracker.refresh().catch(() => {});
      phone = this.tracker.get(udid);
    }
    if (!phone) throw bridgeError("DEVICE_IPHONE_DISCONNECTED");
    if (PHONE_STATES[phone.state]) throw bridgeError(PHONE_STATES[phone.state]);
    return phone;
  }

  async #product(options) {
    const product = await this.build.ensure(options);
    if (!product.problem) return product;
    if (product.problem === "TEAM_NOT_SET")
      throw bridgeError("DEVICE_IPHONE_NEEDS_SIGNING");
    throw notReady(product.problem);
  }

  #check(udid) {
    if (this.#stopped) throw notReady("stopped");
    if (this.#forgotten.has(udid)) throw notReady("forgotten");
  }

  async #launch(udid, { xctestrun, runnerId }) {
    await this.#settle(udid);
    this.#check(udid);
    // Someone else's WebDriverAgent or UI tests (the owner's Appium, Xcode): it is
    // neither used nor stopped, and a second XCTest session might end it.
    if (
      await foreignDriver({
        devicectl: this.devicectl,
        usbmux: this.usbmux,
        udid,
        runnerId,
        ports: [DEVICE_PORT, APPIUM_PORT],
        log: this.log,
      })
    )
      throw bridgeError("DEVICE_IPHONE_DRIVER_IN_USE");
    fs.mkdirSync(this.runRoot, { recursive: true, mode: 0o700 });
    const runDir = fs.mkdtempSync(path.join(this.runRoot, `${udid}-`));
    const session = startXcodebuild({
      env: this.xcodeEnv(),
      cwd: runDir,
      logFile: path.join(this.runRoot, `${udid}.log`),
      extra: {
        TEST_RUNNER_USE_IP: "127.0.0.1",
        TEST_RUNNER_USE_PORT: String(DEVICE_PORT),
        TEST_RUNNER_MJPEG_SERVER_PORT: String(DEVICE_MJPEG_PORT),
        TEST_RUNNER_WDA_PRODUCT_BUNDLE_IDENTIFIER: runnerId,
      },
      args: [
        "test-without-building",
        "-xctestrun",
        xctestrun,
        "-destination",
        `id=${udid}`,
        "-resultBundlePath",
        path.join(runDir, `session-${randomBytes(4).toString("hex")}.xcresult`),
        // Otherwise each session leaves a WebDriverAgent-<hash>/Logs folder in
        // the owner's Xcode DerivedData.
        "-derivedDataPath",
        path.join(runDir, "derived"),
      ],
      ...(this.spawn && { spawn: this.spawn }),
    });
    const entry = { udid, pid: session.pid, xctestrun, session, runDir, forwards: [] };
    this.#pending.set(udid, entry);
    this.#save();
    let exited = null;
    session.exited.then((result) => {
      exited = result;
      // A runner that was up ends with its session (unplugged, crashed).
      if (this.#runners.get(udid)?.entry === entry) {
        this.log(`WebDriverAgent's session on iPhone ${udid} ended.`);
        this.end(udid);
      }
    });
    const failed = () =>
      Object.assign(new Error("the test session ended"), {
        reason: sessionFailure(session.tail()),
      });
    this.#check(udid);
    const ports = this.ports;
    entry.forwards.push(await this.usbmux.forward(udid, DEVICE_PORT, { ports }));
    entry.forwards.push(await this.usbmux.forward(udid, DEVICE_MJPEG_PORT, { ports }));
    const runner = new IphoneRunner({
      udid,
      pid: session.pid,
      port: entry.forwards[0].port,
      mjpegPort: entry.forwards[1].port,
      manifest: this.manifest,
      callMs: this.callMs,
      lockCacheMs: this.lockCacheMs,
      runnerId,
    });
    runner.entry = entry;
    const deadline = Date.now() + this.startMs;
    for (;;) {
      this.#check(udid);
      if (exited) throw failed();
      if (await runner.alive({ strict: true })) break;
      if (Date.now() >= deadline)
        throw Object.assign(new Error("no /status"), { reason: "starting" });
      await sleep(250);
    }
    // It answered already: one slow answer now, as on a busy Mac, must not end the start.
    const status = await runner.status({ timeoutMs: this.callMs });
    if (status?.build?.productBundleIdentifier !== runnerId)
      throw bridgeError("DEVICE_IPHONE_DRIVER_IN_USE");
    await runner.open();
    this.apps.note(udid, runnerId);
    // The runner never comes to the front through xcodebuild; if it does, home.
    try {
      if ((await runner.activeApp())?.bundleId === runnerId) {
        this.log(`WebDriverAgent showed in front on iPhone ${udid}; home was pressed.`);
        await runner.call("POST", "/wda/homescreen");
      }
    } catch {}
    return runner;
  }

  // Waits until the WDA of a runner this bridge just ended has left the phone's port.
  async #settle(udid) {
    const ended = this.#ended.get(udid);
    if (ended === undefined || Date.now() - ended > this.settleMs) return;
    const until = ended + this.settleMs;
    while (Date.now() < until) {
      if (!(await this.usbmux.listening(udid, DEVICE_PORT).catch(() => false))) return;
      await sleep(250);
    }
  }

  #release(entry) {
    const { session, forwards, runDir } = entry.entry ?? entry;
    for (const forward of forwards ?? []) forward.close();
    session?.stop().finally(() => {
      if (runDir) fs.rmSync(runDir, { recursive: true, force: true });
    });
  }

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
          this.log(
            `WebDriverAgent on iPhone ${udid} was not used for a while; it is ended.`,
          );
          this.end(udid);
        }
      if (!this.#runners.size) {
        clearInterval(this.#idle);
        this.#idle = null;
      }
    }, this.idleCheckMs);
    this.#idle.unref?.();
  }

  // Ends a test session an earlier run left, if its pid still runs our session of
  // our build: a pid that is now another program's is left alone.
  #kill({ pid, xctestrun }) {
    if (!Number.isSafeInteger(pid) || pid <= 1 || typeof xctestrun !== "string")
      return false;
    if (!xctestrun.startsWith(`${this.home.cache}${path.sep}`)) return false;
    let args = "";
    try {
      args = this.ps(pid);
    } catch {
      return false;
    }
    if (!args.includes("test-without-building") || !args.includes(xctestrun))
      return false;
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    return true;
  }

  #save() {
    const runners = [...this.#runners.values(), ...this.#pending.values()]
      .map((item) => item.entry ?? item)
      .filter((entry) => entry.pid)
      .map(({ udid, pid, xctestrun }) => ({ udid, pid, xctestrun }));
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file, `${JSON.stringify({ runners })}\n`, { mode: 0o600 });
    } catch {}
  }
}
