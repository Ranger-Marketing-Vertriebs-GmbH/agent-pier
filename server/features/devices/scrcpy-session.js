import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { brief } from "./device-input.js";
import { deviceError } from "./device-source.js";
import {
  DeviceMessageParser,
  KEY,
  SCRCPY_REMOTE,
  TOUCH,
  VideoParser,
  getClipboardMessage,
  keyMessage,
  newScid,
  resetVideoMessage,
  serverCommand,
  setClipboardMessage,
  socketName,
  touchMessage,
} from "./scrcpy-protocol.js";

/*
 * One scrcpy server on a running device, and AgentPier's sockets to it
 * (scrcpy-protocol.js has the bytes). A session is either video with control (the
 * owner's view, device-live-view.js) or control only (one typing call,
 * device-typing.js).
 *
 * `transport` is how the session reaches the device (DeviceService#transport):
 *
 *   exec(args, options)   an adb command that ends (the push of the server file)
 *   spawnOn(args)         an adb command that runs until it is ended (the server)
 *   connect(service)      a stream to an abstract socket on the device, through
 *                         AgentPier's own adb server: no forward, no further port
 *
 * Starting: the server file is pushed to the device unless the caller knows it is
 * there (`pushed`; about 20 ms; `pushServer`), the server starts as a child (`adb shell …`), and
 * its socket is dialled every `retryMs` until it listens (adb answers `closed`
 * before; measured about 115 ms on the pinned emulator). The first socket must
 * deliver the dummy byte and the device's name before the session counts as up.
 *
 * Ending, whoever begins it (close(), a socket that closes or fails, bytes that are
 * not the protocol, session packets without end, the child's exit): both sockets are destroyed, which ends the
 * server on the device (closing the control socket does), the child is killed as a
 * backstop if it still runs after `killMs`, every waiting clipboard call is
 * rejected, and `onEnd(reason)` is told once.
 *
 * Refusals: DEVICE_HELPER_FAILED (the server did not start or ended; `detail` holds
 * a little of what it printed, `missing: true` when the device has no server
 * file), DEVICE_HELPER_TIMEOUT (it did not answer in time), DEVICE_ADB_CANCELLED
 * (`signal` aborted).
 */
const outputBytes = 4096;
/**
 * How many session packets a video may send within SESSION_WINDOW_MS. The encoder
 * sends one when it starts, when it is restarted (at most once a second,
 * device-video-stream.js) and when the screen changes its size; a stream that
 * sends more is not the protocol, and the session ends ("protocol").
 */
export const MAX_SESSIONS = 40;
export const SESSION_WINDOW_MS = 10000;
/**
 * How much video a session may hold back until its owner takes it (`hold`): more
 * than a start can bring at the video's bit rate. A stream that sends more ends
 * the session ("protocol").
 */
export const MAX_HELD_BYTES = 8 * 2 ** 20;
const failed = (detail, extra = {}) =>
  deviceError("DEVICE_HELPER_FAILED", { ...(detail && { detail }), ...extra });
// What app_process prints when the file it should run is not there.
const noFile = /ClassNotFoundException|Could not find or load|No such file/i;

export class ScrcpySession {
  constructor({ child, video, onVideo, onEnd, killMs, hold = false }) {
    Object.assign(this, { child, video, onVideo, onEnd, killMs });
    // The video events that wait for `deliver()`, or null when they are told as
    // they come.
    this.held = hold ? [] : null;
    this.heldBytes = 0;
    this.sockets = [];
    this.control = null;
    /** The size of the current video session, the last config packet, the device's name. */
    this.screen = null;
    this.config = null;
    this.deviceName = null;
    this.ended = false;
    this.reason = null;
    this.output = "";
    this.sequence = 0n;
    // Sequence -> a clipboard call that waits for its acknowledgement.
    this.waiting = new Map();
    // When the last session packets came, at most MAX_SESSIONS of them.
    this.sized = [];
    this.exited = new Promise((resolve) => {
      child.once("close", resolve);
      child.once("error", resolve);
    });
    // Settles when the session ended, whatever the child does then.
    this.over = new Promise((resolve) => (this.finish = resolve));
    const collect = (chunk) => {
      if (this.output.length < outputBytes)
        this.output = (this.output + chunk.toString("utf8")).slice(0, outputBytes);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    this.exited.then(() => this.end("exited"));
  }
  // The first socket is up once the dummy byte and the name were read.
  attach(socket, parser, handle) {
    this.sockets.push(socket);
    socket.on("data", (chunk) => {
      if (this.ended) return;
      let events;
      try {
        events = parser.push(chunk);
      } catch {
        return this.end("protocol");
      }
      for (const event of events) {
        if (event.type === "device") {
          this.deviceName = event.name;
          this.named?.();
        } else handle(event);
        if (this.ended) return;
      }
    });
    socket.on("error", () => this.end("socket"));
    socket.on("close", () => this.end("socket"));
    // It came paused, with its first bytes still to be read.
    socket.resume();
  }
  onVideoEvent(event) {
    if (event.type === "session") {
      const now = Date.now();
      this.sized = this.sized.filter((at) => now - at < SESSION_WINDOW_MS);
      if (this.sized.push(now) > MAX_SESSIONS) return this.end("protocol");
      this.screen = { width: event.width, height: event.height };
    } else if (event.type === "config") this.config = event.data;
    else if (event.type === "codec") return;
    if (this.held) {
      // Not handed over yet (see `deliver`).
      this.heldBytes += event.data?.length ?? 12;
      if (this.heldBytes > MAX_HELD_BYTES) return this.end("protocol");
      this.held.push(event);
      return;
    }
    this.#tell(event);
  }
  #tell(event) {
    try {
      this.onVideo?.(event);
    } catch {
      // A listener's failure is not the session's.
    }
  }
  /**
   * Hands the video over: what came so far is told to `onVideo` in its order,
   * and everything after it as it comes. A session started with `hold` tells
   * nothing before this. The server sends the video as soon as its first socket
   * is taken, while the control socket is still being dialled, so without it a
   * listener would get packets of a session that is not up, that nobody can
   * touch through, and that may still fail.
   */
  deliver() {
    const held = this.held;
    this.held = null;
    for (const event of held ?? []) {
      if (this.ended) return;
      this.#tell(event);
    }
  }
  onDeviceMessage(event) {
    if (event.type === "clipboard") {
      // The answer to the oldest call that asked for the clipboard.
      for (const call of this.waiting.values())
        if (call.read && call.previous === undefined) {
          call.previous = event.text;
          break;
        }
    } else if (event.type === "ack") {
      const call = this.waiting.get(event.sequence);
      if (call) call.settle(null);
    }
  }
  send(bytes) {
    if (this.ended || !this.control) throw failed();
    this.control.write(bytes);
  }
  /**
   * A touch at device pixel (`x`, `y`): `action` is a name of TOUCH. False while the
   * video has no size yet (the server would drop it) or the point is outside.
   */
  touch(action, x, y) {
    const { screen } = this;
    if (!screen || x < 0 || y < 0 || x >= screen.width || y >= screen.height)
      return false;
    this.send(touchMessage(TOUCH[action], x, y, screen));
    return true;
  }
  /** Presses and releases the key with Android code `keycode`. */
  key(keycode) {
    this.send(
      Buffer.concat([keyMessage(KEY.down, keycode), keyMessage(KEY.up, keycode)]),
    );
  }
  /** Asks for a new session, config and key frame (the encoder restarts). */
  resetVideo() {
    this.send(resetVideoMessage());
  }
  /**
   * Sets the device's clipboard to `text` and resolves once the server acknowledged
   * it: `{ previous }`. With `paste` the server then presses PASTE (the key event is
   * sent without waiting for the app). With `read` the clipboard is asked for first,
   * in the same breath: the server handles its messages in order, so the text it
   * held before (`previous`; null when it held none) arrives before the
   * acknowledgement (a rejection carries it as `previous` when it was read;
   * undefined otherwise). Rejects with DEVICE_HELPER_TIMEOUT after `timeoutMs`,
   * DEVICE_HELPER_FAILED when the session ends, DEVICE_ADB_CANCELLED when `signal`
   * aborts.
   */
  setClipboard(text, { paste = false, read = false, timeoutMs = 5000, signal } = {}) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(deviceError("DEVICE_ADB_CANCELLED"));
      const sequence = ++this.sequence;
      const call = { read, previous: undefined };
      const abort = () => call.settle(deviceError("DEVICE_ADB_CANCELLED"));
      const timer = setTimeout(
        () => call.settle(deviceError("DEVICE_HELPER_TIMEOUT")),
        timeoutMs,
      );
      call.settle = (error) => {
        if (!this.waiting.delete(sequence)) return;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        // What the clipboard held, when that was read before the call failed.
        if (error) reject(Object.assign(error, { previous: call.previous }));
        else resolve({ previous: call.previous ?? null });
      };
      this.waiting.set(sequence, call);
      signal?.addEventListener("abort", abort, { once: true });
      try {
        this.send(
          Buffer.concat([
            ...(read ? [getClipboardMessage()] : []),
            setClipboardMessage(text, { paste, sequence }),
          ]),
        );
      } catch (error) {
        call.settle(error);
      }
    });
  }
  /** Ends the session (see above). Idempotent. */
  end(reason) {
    if (this.ended) return;
    this.ended = true;
    this.reason = reason;
    this.finish();
    for (const socket of this.sockets) socket.destroy();
    for (const call of [...this.waiting.values()]) call.settle(failed());
    // The server ends with its control socket; the child follows. Killed if not.
    const timer = setTimeout(() => this.child.kill("SIGKILL"), this.killMs);
    timer.unref?.();
    this.exited.then(() => clearTimeout(timer));
    try {
      this.onEnd?.(reason);
    } catch {
      // A listener's failure is not the session's.
    }
  }
  /** Ends the session and resolves when its child is gone. */
  async close() {
    this.end("closed");
    await this.exited;
  }
}

/**
 * Copies the server `file` to the device behind `transport`: under a name of its
 * own first, then renamed into place, so a server that is started meanwhile reads
 * either the earlier file or the whole new one. Rejects with DEVICE_HELPER_FAILED
 * (`detail` holds a little of what adb said) or what `exec` rejects with.
 */
export async function pushServer(transport, file, { timeoutMs = 5000, signal } = {}) {
  const end = Date.now() + timeoutMs;
  const exec = (args) =>
    transport.exec(args, { timeoutMs: Math.max(1, end - Date.now()), signal });
  const staged = `${SCRCPY_REMOTE}.${randomBytes(4).toString("hex")}.tmp`;
  let answer = await exec(["push", file, staged]);
  if (answer.code === 0)
    answer = await exec(["shell", `mv -f ${staged} ${SCRCPY_REMOTE}`]);
  if (answer.code === 0) return;
  // What is left of it is nobody's.
  await exec(["shell", `rm -f ${staged}`]).catch(() => {});
  throw failed(brief(answer.stderr || answer.stdout, 200));
}

/**
 * Starts a server on the device behind `transport` and resolves its ScrcpySession
 * once it is up.
 *
 * - `file`: the server file on the host (AndroidSdk#scrcpyServer); `pushed`: it is
 *   on the device already.
 * - `video`: with the video socket; `onVideo(event)` hears `session`, `config` and
 *   `frame` events of VideoParser, in order. `onEnd(reason)` hears the end of a
 *   session that was up.
 * - `timeoutMs`: how long the start may take in all; `retryMs`: between two dials;
 *   `killMs`: how long the child may outlive its sockets; `signal` aborts the start.
 * - `hold`: `onVideo` hears nothing until the caller calls `session.deliver()`,
 *   which it does once the session is up and registered as its own; then it hears
 *   everything, from the first event on. Without it events are told as they come,
 *   the first ones before this function resolves.
 * - `onSession(session)`: hears of the session as soon as its child runs, before it
 *   is up, for a caller that ends or awaits it meanwhile (`end()`, `exited`).
 *
 * Rejects as described above; nothing is left running then.
 */
export async function startScrcpy({
  transport,
  file,
  video = false,
  pushed = false,
  onVideo = null,
  onEnd = null,
  timeoutMs = 5000,
  retryMs = 20,
  killMs = 1000,
  signal,
  scid = newScid(),
  onSession = null,
  hold = false,
}) {
  const cancelled = () => {
    if (signal?.aborted) throw deviceError("DEVICE_ADB_CANCELLED");
  };
  cancelled();
  const end = Date.now() + timeoutMs;
  const left = () => Math.max(1, end - Date.now());
  if (!pushed) await pushServer(transport, file, { timeoutMs: left(), signal });
  cancelled();
  const child = await transport.spawnOn(["shell", serverCommand({ scid, video })]);
  let up = false;
  const session = new ScrcpySession({
    child,
    video,
    onVideo,
    onEnd: (reason) => up && onEnd?.(reason),
    killMs,
    hold,
  });
  onSession?.(session);
  const abort = () => session.end("cancelled");
  signal?.addEventListener("abort", abort, { once: true });
  // Aborted while the child was started: the listener would never hear of it.
  if (signal?.aborted) abort();
  // Why a start that did not come up failed, from what the server printed.
  const refusal = () => {
    if (signal?.aborted) return deviceError("DEVICE_ADB_CANCELLED");
    // It still runs: it did not come up in time.
    if (!session.ended) return deviceError("DEVICE_HELPER_TIMEOUT");
    return failed(brief(session.output, 200), {
      ...(noFile.test(session.output) && { missing: true }),
    });
  };
  const dial = async () => {
    for (;;) {
      if (session.ended || Date.now() >= end) throw refusal();
      try {
        const socket = await transport.connect(`localabstract:${socketName(scid)}`, {
          timeoutMs: left(),
        });
        if (!session.ended) return socket;
        socket.destroy();
      } catch {
        // Nothing listens there yet (`closed`), or adb did not answer: tried again.
      }
      await Promise.race([delay(retryMs), session.over]);
    }
  };
  try {
    const first = await dial();
    const named = new Promise((resolve) => (session.named = resolve));
    if (video) {
      session.attach(first, new VideoParser({ meta: true }), (event) =>
        session.onVideoEvent(event),
      );
      session.control = await dial();
      session.attach(session.control, new DeviceMessageParser(), (event) =>
        session.onDeviceMessage(event),
      );
    } else {
      session.control = first;
      session.attach(first, new DeviceMessageParser({ meta: true }), (event) =>
        session.onDeviceMessage(event),
      );
    }
    let timer;
    const late = new Promise((resolve) => (timer = setTimeout(resolve, left(), "late")));
    const outcome = await Promise.race([named, session.over, late]);
    clearTimeout(timer);
    if (session.ended || outcome === "late" || session.deviceName === null)
      throw refusal();
    up = true;
    return session;
  } catch (error) {
    session.end("failed");
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}
