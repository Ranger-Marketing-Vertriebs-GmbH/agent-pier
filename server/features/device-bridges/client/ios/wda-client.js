import http from "node:http";
import { bridgeError } from "../../protocol/frames.js";

/*
 * WebDriverAgent's HTTP routes for one simulator's runner (wda-runner.js starts and
 * ends runners), and for an iPhone's through its usbmux forwards (iphone-runner.js
 * extends it). Pixels in, points to WDA.
 *
 * A refused or reset connection means the runner is gone (`gone: true`, the caller
 * starts it again); WDA's own error, and an answer that does not come in time, are
 * DEVICE_SIMULATOR_DRIVER_FAILED (an iPhone's: `failedCode`) with WDA's message or
 * `timeout` as the detail, and the runner stays. Text goes to /wda/keys in parts of at most 200 characters, each
 * with its own time limit, since WDA answers only once it typed (about 50 ms per
 * character). The lock state and the screen size are asked of WDA when needed.
 */
export const CALL_MS = 30_000;
const STATUS_MS = 2000;
const TAP_MS = 50;
const LONG_MS = 1000;
const TEXT_PART = 200;
const MAX_ANSWER_BYTES = 16 << 20;
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

const firstLine = (text) =>
  String(text ?? "")
    .trim()
    .split("\n")[0]
    .slice(0, 200);
// A failure that means the runner is gone (no answer at all), not WDA's own error.
export const gone = (cause) =>
  Object.assign(new Error("WDA is gone"), { gone: true, cause });
const timedOut = (error) => ["TimeoutError", "AbortError"].includes(error?.name);

/** One simulator's runner: WDA's HTTP routes on `port`, MJPEG on `mjpegPort`. */
export class Runner {
  constructor({
    udid,
    pid,
    port,
    mjpegPort,
    manifest,
    callMs = CALL_MS,
    failedCode = "DEVICE_SIMULATOR_DRIVER_FAILED",
  }) {
    Object.assign(this, { udid, pid, port, mjpegPort, manifest, callMs, failedCode });
    this.session = null;
    this.mjpegSet = false;
  }

  failed(detail) {
    return bridgeError(this.failedCode, detail);
  }

  // WDA's answer to `method route` as `{ answer, text }`.
  async request(method, route, body, { timeoutMs = this.callMs } = {}) {
    let response;
    let text;
    try {
      response = await fetch(`http://127.0.0.1:${this.port}${route}`, {
        method,
        headers: body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await readLimited(response, MAX_ANSWER_BYTES, () =>
        this.failed("answer too large"),
      );
    } catch (error) {
      if (timedOut(error)) throw this.failed("timeout");
      if (typeof error?.code === "string" && error.code.startsWith("DEVICE_"))
        throw error;
      throw gone(error);
    }
    let answer = null;
    try {
      answer = JSON.parse(text);
    } catch {}
    if (response.ok && answer && !answer.value?.error) return { answer, text };
    const value = answer?.value ?? {};
    throw Object.assign(
      this.failed(
        firstLine(
          [value.error, value.message].filter(Boolean).join(": ") ||
            `WDA answered ${response.status}`,
        ),
      ),
      { invalidSession: value.error === "invalid session id" },
    );
  }

  async call(method, route, body, options) {
    return (await this.request(method, route, body, options)).answer.value;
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
    const { answer } = await this.request("POST", "/session", {
      capabilities: { alwaysMatch: {}, firstMatch: [{}] },
    });
    this.session = answer.sessionId ?? answer.value?.sessionId;
    await this.size();
  }

  // The screen in points and its scale, read from WDA (it changes on rotation).
  async size() {
    const screen = await this.call("GET", "/wda/screen");
    const scale = Number(screen?.scale);
    const width = Number(screen?.screenSize?.width);
    const height = Number(screen?.screenSize?.height);
    if (![scale, width, height].every((n) => Number.isFinite(n) && n > 0))
      throw this.failed("no screen size");
    this.screenSize = { width, height, scale };
    return this.screenSize;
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

  // Input on a locked simulator unlocks it first; WDA knows whether it is locked.
  async unlocked() {
    if ((await this.call("GET", "/wda/locked")) === true)
      await this.call("POST", "/wda/unlock");
  }

  /** `{ width, height, scale }` with width and height in pixels. */
  async screen() {
    const { width, height, scale } = await this.size();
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

  /** Types `text` in parts of at most 200 characters (never inside a character). */
  async type(text) {
    await this.unlocked();
    const characters = [...text];
    for (let at = 0; at < characters.length; at += TEXT_PART)
      await this.inSession("POST", "/wda/keys", {
        value: [characters.slice(at, at + TEXT_PART).join("")],
      });
    return {};
  }

  /** `homescreen` or `lock`. */
  async key(key) {
    if (key === "lock") {
      await this.call("POST", "/wda/lock");
      return {};
    }
    await this.unlocked();
    await this.call("POST", "/wda/homescreen");
    return {};
  }

  /** WDA's /status value (an iPhone's names the phone's Wi-Fi address: never sent on). */
  status({ timeoutMs = STATUS_MS } = {}) {
    return this.call("GET", "/status", undefined, { timeoutMs });
  }

  /** Whether the screen is locked, as WDA sees it. */
  async locked() {
    return (await this.call("GET", "/wda/locked")) === true;
  }

  async unlock() {
    await this.call("POST", "/wda/unlock");
  }

  /** Presses a hardware button: `home`, `volumeUp` or `volumeDown`. */
  async pressButton(name) {
    await this.inSession("POST", "/wda/pressButton", { name });
  }

  /** Opens `url` (checked by the caller) as the phone's system would. */
  async openUrl(url) {
    await this.inSession("POST", "/url", { url });
  }

  /** `{ bundleId, name, pid }` of the app in front. */
  activeApp() {
    return this.call("GET", "/wda/activeAppInfo");
  }

  /** The screen as a PNG, from WDA's base64 answer. */
  async screenshotPng() {
    const value = await this.call("GET", "/screenshot", undefined, {
      timeoutMs: 2 * this.callMs,
    });
    const png = typeof value === "string" ? Buffer.from(value, "base64") : null;
    if (!png?.subarray(0, 8).equals(PNG)) throw this.failed("no screenshot");
    return png;
  }

  /** WDA's answer to `/source?format=json`, `{ value: <tree>, … }`, as it sent it. */
  async source() {
    const { answer, text } = await this.request("GET", "/source?format=json", undefined, {
      timeoutMs: 2 * this.callMs,
    });
    if (!answer.value || typeof answer.value !== "object")
      throw this.failed("no element tree");
    return Buffer.from(text);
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
        { host: "127.0.0.1", port: this.mjpegPort, path: "/", timeout: this.callMs },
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

// The body of `response`, at most `max` bytes (`tooLarge()` beyond).
async function readLimited(response, max, tooLarge) {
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
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
