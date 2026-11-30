import { readFrames } from "../../device-bridges/protocol/mjpeg.js";
import {
  IOS_OWNER_KEYS,
  IPHONE_OWNER_KEYS,
  iosOwnerInput,
} from "../device-owner-input.js";
import { refusal } from "../device-registry.js";
import { typedText, typingRoute } from "../device-typing.js";
import { IOS_TYPING, iosTypingMax, untyped } from "./ios-actions.js";
import { textParts } from "./ios-input.js";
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
 * - A frame whose aspect differs from the size known (the simulator was rotated)
 *   has `ios.ui.screen` read again, once per new aspect, so the picture is not
 *   stretched and the owner's taps land where they are meant.
 * - While no frame came yet (WebDriverAgent is fetched or started on the Mac, or
 *   could not stream), the views are shown screenshots: simctl's, as JPEG, at the
 *   pace of device-live-view.js. So are they when the frames stop for
 *   IOS_STALL_MS (WebDriverAgent sends about 24 a second even of a still screen):
 *   the video counts as lost. `driver` tells the views which: "video" once frames
 *   come; "preparing" while the Mac fetches WebDriverAgent (it answers
 *   DEVICE_SIMULATOR_DRIVER_NOT_READY with "absent" or "downloading" before the
 *   channel opened), tried again after `driverRetryMs`; "in-use" when another
 *   WebDriverAgent runs on the simulator (DEVICE_SIMULATOR_DRIVER_IN_USE);
 *   "failed" after any other end. Those two are tried again after `videoRetryMs`,
 *   doubling with every further failure up to MAX_RETRY_MS, and from
 *   `videoRetryMs` again once frames came. `driver` is null before the first
 *   answer and once the simulator no longer runs.
 *
 * An iPhone plugged into the Mac (`iphoneScreen`) is shown the same video, through
 * the bridge's usbmux forward to WebDriverAgent on the phone, but never
 * screenshots: devicectl has none, and WebDriverAgent's own would need the very
 * runner the video waits for. While no frame comes the views are told why instead
 * (`driver`): "starting" while the Mac builds or starts the runner
 * (DEVICE_IPHONE_DRIVER_NOT_READY), tried again after `driverRetryMs` while its
 * channel never opened, three times in a row at most, else backing off; "locked"
 * while the phone asks for its passcode (DEVICE_LOCKED), tried again after
 * `lockedRetryMs` (IPHONE_LOCKED_RETRY_MS) so the video comes soon after the owner
 * unlocks it; "trust" or "automation" while the phone waits for the owner to
 * trust the developer or allow UI automation; "needs-usb" for a phone on the
 * network only (DEVICE_IPHONE_SCREEN_NEEDS_USB); "in-use" while the owner's own
 * WebDriverAgent or UI tests drive it; "failed" after any other end. Those back
 * off as a simulator's failures do.
 *
 * The owner's input becomes the bridge's typed UI operations on the device's queue
 * (device-owner-input.js iosOwnerInput, device-takeover.js), never a live finger.
 */
/** How long the video may send no frame before it counts as lost. */
export const IOS_STALL_MS = 3000;
/** The longest wait before a video that keeps failing is tried again. */
export const MAX_RETRY_MS = 2 * 60 * 1000;
/** How many times in a row a starting iPhone's video is tried again soon. */
export const IPHONE_QUICK_RETRIES = 3;
/** How soon an iPhone's video is tried again while the phone is locked. */
export const IPHONE_LOCKED_RETRY_MS = 5000;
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

// Whether `error` says that the Mac is still fetching WebDriverAgent (its state in
// `detail`: "absent" or "downloading"), rather than that it failed or is starting.
function preparing(error) {
  const notReady =
    error?.code === "DEVICE_SIMULATOR_DRIVER_NOT_READY" ||
    error?.reason === "DEVICE_SIMULATOR_DRIVER_NOT_READY";
  return notReady && ["absent", "downloading"].includes(error?.detail);
}
const inUse = (error) =>
  error?.code === "DEVICE_SIMULATOR_DRIVER_IN_USE" ||
  error?.reason === "DEVICE_SIMULATOR_DRIVER_IN_USE";
// Why a video ended as the views' `driver`, and how soon it is tried again: "soon"
// (driverRetryMs), "locked" (lockedRetryMs) or, without `retry`, backing off.
function simulatorDriver(error, opened) {
  if (!opened && preparing(error)) return { driver: "preparing", retry: "soon" };
  return { driver: inUse(error) ? "in-use" : "failed" };
}
function iphoneDriver(error, opened, quick) {
  const is = (code) => error?.code === code || error?.reason === code;
  if (is("DEVICE_LOCKED")) return { driver: "locked", retry: "locked" };
  if (is("DEVICE_IPHONE_SCREEN_NEEDS_USB")) return { driver: "needs-usb" };
  if (is("DEVICE_IPHONE_DRIVER_IN_USE")) return { driver: "in-use" };
  if (is("DEVICE_IPHONE_DRIVER_NOT_READY")) {
    // The owner's step on the phone: no new start until it is likely done.
    if (["trust", "automation"].includes(error.detail)) return { driver: error.detail };
    // A start under way, or a runner that went away and starts again: asked soon
    // only while the channel never opened, and at most IPHONE_QUICK_RETRIES times
    // in a row, so a runner that keeps failing does not start xcodebuild every 2 s.
    if ([undefined, null, "starting", "refused"].includes(error.detail))
      return opened || quick >= IPHONE_QUICK_RETRIES
        ? { driver: "starting" }
        : { driver: "starting", retry: "soon" };
  }
  return { driver: "failed" };
}
const stalled = () => Object.assign(Error("no frame"), { code: "VIDEO_STALLED" });
// Whether `width` x `height` has another aspect than `size`, beyond rounding.
const turned = (width, height, size) =>
  Math.abs(width / height - size.width / size.height) > 0.02 * (width / height);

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
 * (always null: there is no control socket) and `driver`. `iphone`: the video of
 * an iPhone, whose `driver` names its own reasons.
 */
export class IosVideo {
  constructor(stream, { iphone = false } = {}) {
    this.stream = stream;
    this.iphone = iphone;
    // The quick retries in a row since the last frame (an iPhone's "starting").
    this.quick = 0;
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
    // The wait before the next try after a failure, which doubles (0: none yet).
    this.backoff = 0;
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
    const attempt = {
      stop: new AbortController(),
      readable: null,
      transport: null,
      watchdog: null,
      // The aspect of the frames whose size was last read, and whether it is read.
      aspect: null,
      measuring: false,
    };
    this.current = attempt;
    const { live, stream } = this;
    try {
      const transport = live.devices.iosTransport(stream.id);
      if (!transport)
        throw Object.assign(Error("not running"), { code: "DEVICE_NOT_RUNNING" });
      attempt.transport = transport;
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
      this.#watch(attempt);
    } catch (error) {
      this.#lost(attempt, error);
    }
  }
  // The video counts as lost when no frame comes for IOS_STALL_MS.
  #watch(attempt) {
    const { timers } = this.live;
    timers.clearTimeout(attempt.watchdog);
    attempt.watchdog = timers.setTimeout(
      () => this.#lost(attempt, stalled()),
      this.live.iosStallMs ?? IOS_STALL_MS,
    );
    attempt.watchdog?.unref?.();
  }
  // The frames' aspect changed: the screen's size is read again, once per aspect.
  async #measure(attempt, jpeg) {
    const size = jpegSize(jpeg);
    if (!size || attempt.measuring || !turned(size.width, size.height, this.size)) return;
    const aspect = `${size.width}x${size.height}`;
    if (attempt.aspect === aspect) return;
    attempt.aspect = aspect;
    attempt.measuring = true;
    try {
      const screen = await attempt.transport.ios(
        "ui.screen",
        {},
        { signal: attempt.stop.signal },
      );
      if (this.current !== attempt) return;
      this.size = { width: screen.width, height: screen.height };
      if (this.streaming) this.stream.sized(this.size);
    } catch {
      // The video's own end tells, or the next frame of another aspect asks again.
    } finally {
      attempt.measuring = false;
    }
  }
  #frame(attempt, jpeg) {
    const { stream } = this;
    if (this.current !== attempt || stream.stopped) return;
    this.#watch(attempt);
    this.#measure(attempt, jpeg);
    this.frame = frameOf(
      { seq: ++stream.seq, ...this.size, mimeType: "image/jpeg" },
      jpeg,
    );
    if (!this.streaming) {
      // The first frame: the views are shown video from here on, pictures stop.
      this.streaming = true;
      this.driver = "video";
      this.backoff = 0;
      this.quick = 0;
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
      this.live.timers.clearTimeout(attempt.watchdog);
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
    // Only a driver still being fetched or started before the channel opened, and
    // a locked iPhone, are asked soon.
    const opened = !!attempt.readable;
    const { driver, retry } = this.iphone
      ? iphoneDriver(error, opened, this.quick)
      : simulatorDriver(error, opened);
    if (this.iphone && retry === "soon") this.quick++;
    this.#end();
    this.driver = driver;
    let wait = live.driverRetryMs;
    if (retry === "locked") wait = live.lockedRetryMs ?? IPHONE_LOCKED_RETRY_MS;
    else if (!retry) {
      this.backoff = this.backoff
        ? Math.min(2 * this.backoff, MAX_RETRY_MS)
        : live.videoRetryMs;
      wait = this.backoff;
    }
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
    this.backoff = 0;
    this.quick = 0;
    this.driver = null;
    this.#end();
  }
}

export const iosScreen = Object.freeze({
  platform: "ios",
  keys: IOS_OWNER_KEYS,
  /** Whether views are shown screenshots while no video runs. */
  pictures: true,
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
  /**
   * The owner's `text`, typed as it is into the field focused on the simulator, as
   * the tools type it (ios-actions.js): in parts of IOS_TYPING.part, each its own
   * request, refused whole when it could not be typed in time, and
   * DEVICE_TEXT_UNCERTAIN when a part fails after the first was typed (nothing is
   * typed twice).
   */
  async type(stream, text, { caller, start, max }) {
    typingRoute(text, max);
    const value = typedText(text);
    const most = iosTypingMax();
    if (value.length > most)
      throw refusal("DEVICE_TEXT_TOO_LONG", 400, {
        platform: "ios",
        maxCharacters: most,
      });
    let typed = 0;
    await stream.live.devices.call(
      stream.id,
      async ({ ios }) => {
        for (const part of textParts(value, IOS_TYPING.part)) {
          try {
            await ios("ui.type", { text: part });
          } catch (error) {
            if (!typed && untyped(error)) throw error;
            throw refusal("DEVICE_TEXT_UNCERTAIN", 409, {
              detail: `The first ${typed} of ${value.length} characters were typed.`,
            });
          }
          typed += part.length;
        }
      },
      { caller, start },
    );
    return { typed, via: "keys" };
  },
});

/**
 * An iPhone's: the same video and typing, the iPhone's keys, and no screenshots
 * while no video runs (`pictures: false`): the views are told why (`driver`).
 */
export const iphoneScreen = Object.freeze({
  ...iosScreen,
  keys: IPHONE_OWNER_KEYS,
  pictures: false,
  picture: async () => null,
  video: (stream) => new IosVideo(stream, { iphone: true }),
  input: (command, screen) => iosOwnerInput(command, screen, "phone"),
});
