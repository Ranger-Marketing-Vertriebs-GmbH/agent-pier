import { readFrames } from "../../device-bridges/protocol/mjpeg.js";
import { IOS_OWNER_KEYS, iosOwnerInput } from "../device-owner-input.js";
import { typedText, typingRoute } from "../device-typing.js";
import { collect } from "./ios-stream.js";

/*
 * How the owner's live view (device-live-view.js) shows an iOS Simulator of a
 * paired Mac. The browser needs no decoder of its own: everything is a picture
 * frame (`image/jpeg`), which every browser shows.
 *
 * - Video: WebDriverAgent's MJPEG frames, on the `ios` channel `video` of the
 *   bridge (client/ios/wda-ops.js), opened beside the device's queue while at
 *   least one visible view exists and closed with the last one. Before it opens,
 *   `ios.ui.screen` names the screen's size in device pixels, which every frame's
 *   header carries (WebDriverAgent scales its JPEGs down; the page scales the
 *   picture to its box either way, and the owner's input is in device pixels, as
 *   the tools' is).
 * - The newest frame wins, at every step: the bridge sends a frame only once the
 *   one before took the channel's credit (protocol/mjpeg.js); here every frame is
 *   read at once and kept as the one waiting for each view; a view gets it when
 *   its socket has drained (`viewer.drained()`) and at most every `MIN_GAP_MS` (30
 *   frames a second). A view that falls behind therefore skips frames and shows
 *   the newest one as soon as it catches up; nothing queues up behind it.
 * - While no frame came yet (WebDriverAgent is fetched or started on the Mac, or
 *   could not stream), the views are shown screenshots: simctl's, as JPEG, at the
 *   pace of device-live-view.js. `driver` tells the views which: "video" once
 *   frames come, "preparing" while the Mac answers
 *   DEVICE_SIMULATOR_DRIVER_NOT_READY (tried again after `driverRetryMs`),
 *   "failed" after any other end (tried again after `videoRetryMs`), null before
 *   the first answer and once the simulator no longer runs.
 *
 * The owner's input becomes the bridge's typed UI operations on the device's queue
 * (device-owner-input.js iosOwnerInput, device-takeover.js), never a live finger.
 */
/** The least time between two frames to one view: 30 frames a second at most. */
export const MIN_GAP_MS = Math.ceil(1000 / 30);
// How soon a view whose socket was not drained is looked at again.
const DRAIN_MS = 50;
const owner = Object.freeze({ kind: "owner" });

/** Width and height of a JPEG, from its first start-of-frame marker; null without one. */
export function jpegSize(image) {
  if (!Buffer.isBuffer(image) || image[0] !== 0xff || image[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < image.length;) {
    if (image[at] !== 0xff) return null;
    const marker = image[at + 1];
    const length = image.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: image.readUInt16BE(at + 5), width: image.readUInt16BE(at + 7) };
    at += 2 + length;
  }
  return null;
}

// Whether `error` says that WebDriverAgent is not ready on the Mac yet (its state
// in `detail`: "absent", "downloading", "starting"), rather than that it failed.
function preparing(error) {
  const notReady =
    error?.code === "DEVICE_SIMULATOR_DRIVER_NOT_READY" ||
    error?.reason === "DEVICE_SIMULATOR_DRIVER_NOT_READY";
  return notReady && error?.detail !== "failed";
}

/** A picture frame: four bytes of header length, the JSON header, the image. */
function frameOf(header, image) {
  const text = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(text.length);
  return Buffer.concat([length, text, image]);
}

/**
 * The video of one simulator for its stream (DeviceStream of device-live-view.js),
 * with the interface of device-video-stream.js's DeviceVideo that the stream and
 * the takeover use: `sync()`, `serves(entry)`, `join(entry)`, `stop()`, `session`
 * (always null: there is no control socket) and `driver`.
 */
export class IosVideo {
  constructor(stream) {
    this.stream = stream;
    this.live = stream.live;
    this.session = null;
    this.driver = null;
    // The attempt that is opening or streaming: `{ stop, readable }`.
    this.current = null;
    // Whether frames come: only then are the views shown video.
    this.streaming = false;
    this.size = null;
    // The newest frame as sent, for a view that joins.
    this.frame = null;
    this.retryAt = -Infinity;
    this.retryTimer = null;
    this.flushTimer = null;
  }
  /** Whether `entry` is shown video rather than pictures. */
  serves(entry) {
    return entry.visible && this.streaming;
  }
  /** The views or the device changed: the video opens or closes accordingly. */
  sync() {
    const { live, stream } = this;
    const wanted =
      !stream.stopped &&
      [...stream.viewers].some((entry) => entry.visible) &&
      stream.status() === "live" &&
      live.now() >= this.retryAt;
    if (wanted && !this.current) this.#open();
    else if (!wanted && this.current) this.#close();
  }
  async #open() {
    const attempt = { stop: new AbortController(), readable: null };
    this.current = attempt;
    const { live, stream } = this;
    try {
      const transport = live.devices.iosTransport(stream.id);
      if (!transport)
        throw Object.assign(Error("not running"), { code: "DEVICE_NOT_RUNNING" });
      const signal = attempt.stop.signal;
      const screen = await transport.ios("ui.screen", {}, { signal });
      if (this.current !== attempt) return;
      const readable = await transport.iosStream("video", {}, { signal });
      if (this.current !== attempt) return readable.destroy();
      attempt.readable = readable;
      this.size = { width: screen.width, height: screen.height };
      const reader = readFrames((jpeg) => this.#frame(attempt, jpeg));
      const lost = (error) => this.#lost(attempt, error);
      reader.on("error", lost);
      readable.on("error", lost);
      readable.on("close", () => lost(null));
      readable.pipe(reader);
    } catch (error) {
      this.#lost(attempt, error);
    }
  }
  #frame(attempt, jpeg) {
    const { stream } = this;
    if (this.current !== attempt || stream.stopped) return;
    this.frame = frameOf(
      { seq: ++stream.seq, ...this.size, mimeType: "image/jpeg" },
      jpeg,
    );
    if (!this.streaming) {
      // The first frame: the views are shown video from here on, pictures stop.
      this.streaming = true;
      this.driver = "video";
      stream.sized(this.size);
      stream.set();
      stream.videoChanged();
    }
    for (const entry of stream.viewers)
      if (this.serves(entry)) entry.waiting = this.frame;
    this.#flush();
  }
  // Each view gets the newest frame that waits for it, when it has drained and its
  // last frame is at least MIN_GAP_MS old; the others are looked at again later.
  #flush() {
    const { live, stream } = this;
    live.timers.clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const now = live.now();
    let next = Infinity;
    for (const entry of [...stream.viewers]) {
      if (!entry.waiting || !this.serves(entry)) continue;
      const due = (entry.sentAt ?? -Infinity) + MIN_GAP_MS;
      if (now < due) next = Math.min(next, due);
      else if (!(entry.viewer.drained?.() ?? true)) next = Math.min(next, now + DRAIN_MS);
      else {
        const frame = entry.waiting;
        entry.waiting = null;
        entry.sentAt = now;
        entry.viewer.frame(frame);
      }
    }
    if (next < Infinity) {
      this.flushTimer = live.timers.setTimeout(() => this.#flush(), next - now);
      this.flushTimer?.unref?.();
    }
  }
  /** `entry` became a view of the video: the newest frame, as soon as it can take it. */
  join(entry) {
    if (!this.serves(entry) || !this.frame) return;
    entry.waiting = this.frame;
    this.#flush();
  }
  // Ends the attempt that runs, if any, and what was shown of it.
  #end() {
    const attempt = this.current;
    this.current = null;
    if (attempt) {
      attempt.stop.abort();
      attempt.readable?.destroy();
    }
    this.live.timers.clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.frame = null;
    for (const entry of this.stream.viewers) entry.waiting = null;
    const was = this.streaming;
    this.streaming = false;
    // The views that were shown video are shown the next picture even when the
    // screen did not change since the last one.
    if (was) this.stream.image = null;
    return was;
  }
  #close() {
    this.#end();
  }
  // The video did not open or ended by itself: pictures until the next try.
  #lost(attempt, error) {
    if (this.current !== attempt) return;
    const { live, stream } = this;
    this.#end();
    this.driver = preparing(error) ? "preparing" : "failed";
    const wait = this.driver === "preparing" ? live.driverRetryMs : live.videoRetryMs;
    this.retryAt = live.now() + wait;
    live.timers.clearTimeout(this.retryTimer);
    this.retryTimer = live.timers.setTimeout(() => {
      this.retryTimer = null;
      this.retryAt = -Infinity;
      stream.videoChanged();
    }, wait);
    this.retryTimer?.unref?.();
    stream.set();
    stream.videoChanged();
  }
  /** The device no longer runs, or the stream ends: no video, and no wait for a retry. */
  stop() {
    this.live.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAt = -Infinity;
    this.driver = null;
    this.#end();
  }
}

export const iosScreen = Object.freeze({
  platform: "ios",
  keys: IOS_OWNER_KEYS,
  /**
   * One screenshot of the simulator of `stream` (simctl's, as JPEG: a tenth of
   * the PNG's bytes): `{ image, width, height, mimeType }`, or null when the Mac
   * answered no picture that fits. Throws what the device service throws.
   */
  async picture(stream) {
    const { devices, frameBytes, captureTimeoutMs } = stream.live;
    const shot = await devices.call(
      stream.id,
      async ({ iosStream }) => {
        const readable = await iosStream("screenshot", { type: "jpeg" });
        return collect(readable, frameBytes);
      },
      {
        caller: owner,
        start: false,
        use: false,
        signal: AbortSignal.timeout(captureTimeoutMs),
      },
    );
    const size = shot.truncated ? null : jpegSize(shot.buffer);
    return size && { image: shot.buffer, ...size, mimeType: "image/jpeg" };
  },
  video: (stream) => new IosVideo(stream),
  input: (command, screen) => iosOwnerInput(command, screen),
  /** The owner's `text`, typed as it is into the field focused on the simulator. */
  async type(stream, text, { caller, start, max }) {
    typingRoute(text, max);
    const typed = typedText(text);
    await stream.live.devices.call(
      stream.id,
      ({ ios }) => ios("ui.type", { text: typed }),
      { caller, start },
    );
    return { typed: typed.length, via: "keys" };
  },
});
