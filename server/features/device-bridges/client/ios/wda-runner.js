import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { closeConnection } from "../../../../lib/socket-errors.js";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { bridgeError } from "../../protocol/frames.js";
import { iosHome } from "./created.js";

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
 * - The runner is not one of the owner's apps: it needs no `simulatorApps` consent,
 *   and nothing AgentPier sends chooses what is installed or launched here (the
 *   requests carry a udid and coordinates only). Its bundle id is refused for
 *   every app request (ios-guards.js), so AgentPier cannot launch it without
 *   USE_IP, replace it or stop it.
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
 *   DEVICE_SIMULATOR_DRIVER_FAILED with its message.
 * - Coordinates are screenshot pixels, as on Android; WDA works in points, so they
 *   are divided by the screen's scale (`/wda/screen`).
 * - Shutdown, erase and delete through the bridge end the simulator's runner first,
 *   and so does the bridge's stop.
 */
export const WDA_PORTS = Object.freeze([47700, 47799]);
const START_MS = 60_000;
const STATUS_MS = 2000;
const CALL_MS = 30_000;
const SOURCE_MS = 60_000;
const INSTALL_MS = 120_000;
const LAUNCH_MS = 60_000;
const TAP_MS = 50;
const LONG_MS = 1000;
const MAX_SOURCE_BYTES = 16 << 20;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const firstLine = (text) =>
  String(text ?? "")
    .trim()
    .split("\n")[0]
    .slice(0, 200);
// A failure that means the runner is gone (no answer at all), not WDA's own error.
const gone = (cause) => Object.assign(new Error("WDA is gone"), { gone: true, cause });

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

/** One simulator's runner: WDA's HTTP routes on `port`, MJPEG on `mjpegPort`. */
class Runner {
  constructor({ udid, pid, port, mjpegPort, manifest }) {
    Object.assign(this, { udid, pid, port, mjpegPort, manifest });
    this.session = null;
    this.screenSize = null;
    this.locked = false;
    this.mjpegSet = false;
  }

  async call(method, route, body, { timeoutMs = CALL_MS, raw = false } = {}) {
    let response;
    try {
      response = await fetch(`http://127.0.0.1:${this.port}${route}`, {
        method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw gone(error);
    }
    let text;
    try {
      text = await readLimited(response, MAX_SOURCE_BYTES);
    } catch (error) {
      if (error?.code) throw error;
      throw gone(error);
    }
    let answer = null;
    try {
      answer = JSON.parse(text);
    } catch {}
    if (response.ok && answer && !answer.value?.error) return raw ? answer : answer.value;
    const value = answer?.value ?? {};
    throw Object.assign(
      bridgeError(
        "DEVICE_SIMULATOR_DRIVER_FAILED",
        firstLine(
          [value.error, value.message].filter(Boolean).join(": ") ||
            `WDA answered ${response.status}`,
        ),
      ),
      { invalidSession: value.error === "invalid session id" },
    );
  }

  async alive() {
    try {
      const status = await this.call("GET", "/status", undefined, {
        timeoutMs: STATUS_MS,
      });
      return status?.ready === true;
    } catch {
      return false;
    }
  }

  async open() {
    const answer = await this.call(
      "POST",
      "/session",
      { capabilities: { alwaysMatch: {}, firstMatch: [{}] } },
      { raw: true },
    );
    this.session = answer.sessionId ?? answer.value?.sessionId;
    const screen = await this.call("GET", "/wda/screen");
    const scale = Number(screen?.scale);
    const width = Number(screen?.screenSize?.width);
    const height = Number(screen?.screenSize?.height);
    if (![scale, width, height].every((n) => Number.isFinite(n) && n > 0))
      throw bridgeError("DEVICE_SIMULATOR_DRIVER_FAILED", "no screen size");
    this.screenSize = { width, height, scale };
  }

  // A call of this runner's session; a session WDA no longer knows is opened again
  // once.
  async inSession(method, route, body) {
    try {
      return await this.call(method, `/session/${this.session}${route}`, body);
    } catch (error) {
      if (!error.invalidSession) throw error;
      await this.open();
      return this.call(method, `/session/${this.session}${route}`, body);
    }
  }

  points(x, y) {
    const { scale } = this.screenSize;
    return { x: x / scale, y: y / scale };
  }

  async unlocked() {
    if (!this.locked) return;
    await this.call("POST", "/wda/unlock");
    this.locked = false;
  }

  /** `{ width, height, scale }` with width and height in pixels. */
  screen() {
    const { width, height, scale } = this.screenSize;
    return {
      width: Math.round(width * scale),
      height: Math.round(height * scale),
      scale,
    };
  }

  async pointer(actions) {
    await this.unlocked();
    await this.inSession("POST", "/actions", {
      actions: [
        { type: "pointer", id: "finger1", parameters: { pointerType: "touch" }, actions },
      ],
    });
    return {};
  }

  tap({ x, y, long = false }) {
    return this.pointer([
      { type: "pointerMove", duration: 0, ...this.points(x, y) },
      { type: "pointerDown", button: 0 },
      { type: "pause", duration: long ? LONG_MS : TAP_MS },
      { type: "pointerUp", button: 0 },
    ]);
  }

  swipe({ from, to, ms }) {
    return this.pointer([
      { type: "pointerMove", duration: 0, ...this.points(from.x, from.y) },
      { type: "pointerDown", button: 0 },
      { type: "pointerMove", duration: ms, ...this.points(to.x, to.y) },
      { type: "pointerUp", button: 0 },
    ]);
  }

  async type(text) {
    await this.unlocked();
    await this.inSession("POST", "/wda/keys", { value: [text] });
    return {};
  }

  /** `homescreen` or `lock` (the next input unlocks first). */
  async key(key) {
    if (key === "lock") {
      await this.call("POST", "/wda/lock");
      this.locked = true;
      return {};
    }
    await this.unlocked();
    await this.call("POST", "/wda/homescreen");
    return {};
  }

  /** WDA's element tree (`/source?format=json`), as JSON text. */
  async source() {
    const tree = await this.call("GET", "/source?format=json", undefined, {
      timeoutMs: SOURCE_MS,
    });
    return Buffer.from(JSON.stringify(tree));
  }

  /**
   * The MJPEG broadcaster's multipart body (an http.IncomingMessage), after the
   * frame rate, quality and scale of the manifest are set on the first use.
   */
  async video() {
    if (!this.mjpegSet) {
      const { framerate, quality, scaling } = this.manifest.mjpeg;
      await this.inSession("POST", "/appium/settings", {
        settings: {
          mjpegServerFramerate: framerate,
          mjpegServerScreenshotQuality: quality,
          mjpegScalingFactor: scaling,
        },
      });
      this.mjpegSet = true;
    }
    return new Promise((resolve, reject) => {
      const request = http.get(
        { host: "127.0.0.1", port: this.mjpegPort, path: "/", timeout: CALL_MS },
        (response) => {
          request.setTimeout(0);
          if (response.statusCode !== 200) {
            response.resume();
            reject(gone(new Error(`MJPEG ${response.statusCode}`)));
            return;
          }
          resolve(response);
        },
      );
      request.once("timeout", () => request.destroy(new Error("timeout")));
      request.once("error", (error) => reject(gone(error)));
    });
  }
}

// The body of `response`, at most `max` bytes.
async function readLimited(response, max) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw bridgeError("DEVICE_SIMULATOR_DRIVER_FAILED", "answer too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class WdaRunners {
  #runners = new Map();
  #starting = new Map();

  constructor({
    setup,
    simctl,
    tracker,
    home,
    manifest = iosManifest,
    ports = WDA_PORTS,
    startMs = START_MS,
    ps = processArgs,
    log = () => {},
  }) {
    Object.assign(this, { setup, simctl, tracker, manifest, ports, startMs, ps, log });
    this.file = path.join(iosHome(home), "runners.json");
  }

  /** The running runner of `udid`, started (or started again) when needed. */
  async runner(udid) {
    const current = this.#runners.get(udid);
    if (current && (await current.alive())) return current;
    if (current) this.end(udid);
    if (!this.#starting.has(udid)) {
      const start = this.#start(udid).finally(() => this.#starting.delete(udid));
      this.#starting.set(udid, start);
    }
    return this.#starting.get(udid);
  }

  /** Runs `work(runner)`; a runner that goes away meanwhile is ended. */
  async use(udid, work) {
    const runner = await this.runner(udid);
    try {
      return await work(runner);
    } catch (error) {
      if (!error?.gone) throw error;
      this.end(udid);
      throw await this.why(udid);
    }
  }

  /** Ends the runner of `udid` (its process, if it is still this runner). */
  end(udid) {
    const runner = this.#runners.get(udid);
    this.#runners.delete(udid);
    if (runner) this.#kill(runner);
    this.#save();
  }

  /** Ends every runner of this bridge at once (its stop, its exit). */
  endAll() {
    for (const runner of this.#runners.values()) this.#kill(runner);
    this.#runners.clear();
    this.#save();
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
        const runner = await this.#launch(udid, app);
        await runner.open();
        this.setup.runnerStarted();
        return runner;
      } catch (error) {
        // What was launched of it does not stay.
        this.end(udid);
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

  async #launch(udid, app) {
    const [port, mjpegPort] = await this.#freePorts();
    const install = await this.simctl.run(["install", udid, app], {
      timeoutMs: INSTALL_MS,
    });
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
    const pid = Number.parseInt(/:\s*(\d+)\s*$/m.exec(launched.stdout)?.[1] ?? "", 10);
    if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("launch: no pid");
    const runner = new Runner({ udid, pid, port, mjpegPort, manifest: this.manifest });
    this.#runners.set(udid, runner);
    this.#save();
    const end = Date.now() + this.startMs;
    while (Date.now() < end) {
      if (await runner.alive()) return runner;
      await sleep(100);
    }
    throw new Error("no answer from /status");
  }

  // Two free loopback ports of the range that no runner of this bridge holds.
  async #freePorts() {
    const held = new Set(
      [...this.#runners.values()].flatMap((runner) => [runner.port, runner.mjpegPort]),
    );
    const found = [];
    for (let port = this.ports[0]; port <= this.ports[1] && found.length < 2; port++)
      if (!held.has(port) && (await portFree(port))) found.push(port);
    if (found.length < 2) throw bridgeError("DEVICE_PORTS_BUSY");
    return found;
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
    if (
      !args.includes(`/${udid}/data/Containers/Bundle/Application/`) ||
      !args.includes(`/${this.manifest.wda.app}/`)
    )
      return;
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  }

  #save() {
    const runners = [...this.#runners.values()].map(({ udid, pid, port, mjpegPort }) => ({
      udid,
      pid,
      port,
      mjpegPort,
    }));
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file, `${JSON.stringify({ runners })}\n`, { mode: 0o600 });
    } catch {}
  }
}
