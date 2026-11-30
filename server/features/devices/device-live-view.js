import { androidScreen } from "./android-live-screen.js";
import { refusal } from "./device-registry.js";
import { DeviceScrcpy } from "./device-scrcpy.js";
import { DeviceTyping } from "./device-typing.js";
import {
  IPHONE_LOCKED_RETRY_MS,
  iosScreen,
  iphoneScreen,
} from "./ios/ios-live-screen.js";
import {
  DeviceTakeover,
  graceMs,
  leaseMs,
  maxInputs,
  renewMs,
  warnMs,
} from "./device-takeover.js";

/*
 * The owner's live view of a device (docs/devices.md "Watch a device"): the
 * device's screen, shared by every view of it, and the takeover
 * (device-takeover.js). How the screen is read is the platform's (`screenFor`):
 * Android's (android-live-screen.js: screencap pictures, scrcpy video) or iOS's
 * (ios/ios-live-screen.js: simctl pictures, WebDriverAgent's MJPEG frames as
 * pictures). A view that can get the device's video is shown it; every other
 * view, and every view while no video runs, is shown repeated screenshots, which
 * the rest of this text is about. Screenshots are read through the device's own
 * queue as the owner, and only the newest stays in memory, for a view that joins;
 * frames never reach a disk or a log.
 *
 * Sharing the device with tool calls:
 * - A frame waits for a moment in which nothing runs or waits on the device's queue
 *   (DeviceService#quiet), and meanwhile frames are dropped, not queued. Only when
 *   the device was busy for `patienceMs` on end (calls that follow each other
 *   without a gap) does one frame take its turn on the queue behind the calls that
 *   wait, so the owner still sees an agent work. Either way at most one frame is
 *   ever asked for at a time, and a tool call waits for one frame at most.
 * - From the start of one frame to the start of the next at least `frameMs` pass
 *   (FRAME_MS, about 3 frames a second), and after a frame the device is left
 *   alone for as long as the frame took, so the view takes at most half of a slow
 *   device's time.
 * - A frame equal to the last one is not sent. After `idleAfter` equal frames in a
 *   row the screen is read every `idleFrameMs` only, until it changes or the owner
 *   sends input.
 *
 * The capture runs only while a view that is shown pictures is visible and the
 * device runs. A view counts
 * as a viewer of the device (DeviceService#watch) while it is visible: the device
 * is then not stopped for another one and stops after 60 instead of 15 minutes
 * without use. Reading the screen is no use (`use: false`), so a device that is
 * only watched still stops after those 60 minutes; the owner's input is use. A
 * stopped device is never started by a view.
 *
 * Views get `state(snapshot)`, `frame(bytes)`, `video(bytes)` (a message of
 * device-video-stream.js; it answers false when the view could not take it),
 * `drained()` (whether what was sent to the view has left: no backlog) and
 * `end(reason)`: "gone" after the
 * device was deleted, "hidden" for a hidden view that made room for another one,
 * nothing when the live view closes. The snapshot:
 *
 *   {
 *     id, name,
 *     platform,     "android" or "ios"
 *     keys,         the names of the keys the owner may press there
 *     driver,       iOS: what shows the screen, "video" (WebDriverAgent's frames),
 *                   "preparing" (it is not ready on the Mac yet: screenshots
 *                   meanwhile), "in-use", "failed" (it could not stream:
 *                   screenshots) or null (not known yet); an iPhone also
 *                   "starting", "locked", "trust", "automation" and "needs-usb",
 *                   and never screenshots (ios/ios-live-screen.js); null on
 *                   Android
 *     status,       "live" | "starting" | "stopping" | "stopped" | "failed" |
 *                   "busy" (a reset or delete) | "gone" (deleted; the view ends)
 *     failure,      the device's `{ code, at, reason? }` while it failed
 *     presence,     a phone's `{ online, reason }` (DEVICE_BRIDGE_OFFLINE while its
 *                   computer is away), null for an emulator
 *     screen,       { width, height } in device pixels once a frame was read or
 *                   the video named its size
 *     frameMs,      the least time between two frames
 *     control,      null or { holder, warning, expiresAt } (device-websocket.js
 *                   turns it into `{ held, mine, warning, expiresAt }`)
 *     takeoverRequests   the device view's: who asks the owner to take over
 *   }
 *
 * A frame is four bytes (the length of a JSON header, big-endian), the header
 * `{ seq, width, height, mimeType }` and the image, like the agent browser's.
 */
/**
 * The least time from the start of one frame to the start of the next. Measured on
 * the pinned emulator (720 x 1600, macOS on Apple silicon, 2026-11-28): a frame
 * takes 91 to 199 ms (median about 130 ms, a PNG of about 120 KB); Linux x64 was not
 * measured at this size (the spike's larger screen took several times as long). At 350 ms the view takes about a third of
 * a fast device's time and, with the pause after each frame, at most half of a slow
 * one's.
 */
export const FRAME_MS = 350;
/**
 * Views of one device at once (several tabs and devices of the owner). Hidden ones
 * count, and make room when a further view comes (DeviceLiveView#subscribe).
 */
export const maxViewers = 8;

/** How the live view reads the screen of a device of `platform` (`phone`: a phone). */
export const screenFor = (platform, phone = false) =>
  platform === "ios" ? (phone ? iphoneScreen : iosScreen) : androidScreen;

export class DeviceLiveView {
  /**
   * - `devices`: the DeviceService.
   * - `onHandBack({ device: { id, name }, reason, callers })`: a takeover ended and
   *   these agents and sessions (`[{ kind, id, name, context? }]`) waited for it.
   *   `reason` is the takeover's (device-takeover.js); "reset" comes once the reset
   *   that ended it is over.
   * - `frameMs`, `idleFrameMs`, `idleAfter`, `retryMs` (how soon a dropped frame is
   *   tried again), `patienceMs` (how long a frame waits for an empty queue), `captureTimeoutMs`, `frameBytes` (a larger screenshot is not
   *   shown) and the takeover's `leaseMs`, `warnMs`, `graceMs`, `renewMs`,
   *   `maxInputs`; `now` and `timers` are replaced in tests.
   * - `scrcpy` (DeviceScrcpy) and `typing` (DeviceTyping): the helper on the
   *   devices, for video and for the owner's text; `videoRetryMs`: how long a
   *   video that failed, or a view that stalled, is left alone; `keyFrameMs`: the
   *   least time between two key frames the views ask for, which grows to
   *   `keyMaxMs` for a view that keeps asking; `videoStallMs`: how long a view may
   *   go without a key frame it can take before it is shown pictures
   *   (device-video-stream.js); `sizeMs`: the least time between two states that
   *   tell the views a new size of the video; `driverRetryMs`: how soon an iOS
   *   video is tried again while WebDriverAgent is not ready on the Mac;
   *   `lockedRetryMs`: how soon an iPhone's while the phone is locked.
   */
  constructor({
    devices,
    onHandBack = null,
    now = Date.now,
    timers = { setTimeout, clearTimeout },
    frameMs = FRAME_MS,
    idleFrameMs = 1000,
    idleAfter = 10,
    retryMs = 100,
    patienceMs = 700,
    captureTimeoutMs = 5000,
    frameBytes = 4 * 2 ** 20,
    scrcpy = new DeviceScrcpy({ devices }),
    typing = new DeviceTyping({ devices, scrcpy }),
    videoRetryMs = 30000,
    keyFrameMs = 1000,
    keyMaxMs = 16 * keyFrameMs,
    videoStallMs = 10000,
    sizeMs = 250,
    driverRetryMs = 2000,
    lockedRetryMs = IPHONE_LOCKED_RETRY_MS,
    ...lease
  }) {
    Object.assign(this, { devices, onHandBack, now, timers });
    Object.assign(this, { scrcpy, typing, videoRetryMs, keyFrameMs });
    Object.assign(this, { keyMaxMs, videoStallMs, sizeMs, driverRetryMs, lockedRetryMs });
    Object.assign(this, { frameMs, idleFrameMs, idleAfter, retryMs, patienceMs });
    Object.assign(this, { captureTimeoutMs, frameBytes });
    Object.assign(this, { leaseMs, warnMs, graceMs, renewMs, maxInputs }, lease);
    this.streams = new Map();
    // Device id -> who waited for a takeover that a reset ended, until it is over.
    this.resets = new Map();
    this.closed = false;
    this.unwatch = devices.onChanged(() => {
      for (const stream of [...this.streams.values()]) stream.refresh();
      this.settleResets();
    });
  }
  /**
   * A reset ended the takeover of `device`: who waited (`callers`) hears of it when
   * the reset is over, not while every call still answers DEVICE_BUSY.
   */
  afterReset(device, callers) {
    let resetAt = null;
    try {
      resetAt = this.devices.resetAt(device.id);
    } catch {
      return;
    }
    this.resets.set(device.id, { device, callers, resetAt });
  }
  // Announces the resets that are over: as a reset when the device was reset (its
  // apps and data are gone), as an ordinary end when the reset failed. A device
  // that is gone meanwhile is nobody's to hear of.
  settleResets() {
    for (const [id, { device, callers, resetAt }] of [...this.resets]) {
      let done;
      try {
        if (this.devices.status(id)?.operation) continue;
        done = this.devices.resetAt(id) !== resetAt;
      } catch {
        this.resets.delete(id);
        continue;
      }
      this.resets.delete(id);
      this.announce({ device, reason: done ? "reset" : "stopped", callers });
    }
  }
  /** Tells `onHandBack`; a failure there never fails what ended the takeover. */
  announce(event) {
    try {
      this.onHandBack?.(event);
    } catch (error) {
      console.error(
        `Android devices: the hand-back could not be announced (${error?.code || "unknown"}).`,
      );
    }
  }
  /**
   * Adds a view of device `id` for login session `holder`. Returns `{ close(),
   * visible(shown), video(wanted), take({ move }), handBack(), extend(),
   * input(command), lift(), leave() }`. A view is shown pictures until it asks for
   * video (`video(true)`: it can decode it), and again when it says it cannot
   * (`video(false)`, after a decoder error); asking again starts it anew at a key
   * frame.
   * A device has at most `maxViewers` views. When they are taken, a hidden one
   * (the oldest, never one of the login that holds the device) ends with
   * `end("hidden")` to make room. Throws DEVICE_NOT_FOUND (404), with `code:
   * "TOO_MANY_VIEWS"` when no view can make room, and DEVICE_UNAVAILABLE (`reason`
   * DEVICES_SHUTTING_DOWN) once the live view is closed: a page that connects
   * again while AgentPier stops gets no view and takes nothing over.
   */
  subscribe(id, viewer, { holder = null } = {}) {
    if (this.closed)
      throw refusal("DEVICE_UNAVAILABLE", 409, { reason: "DEVICES_SHUTTING_DOWN" });
    // Throws DEVICE_NOT_FOUND.
    this.devices.device(id);
    let stream = this.streams.get(id);
    if (!stream) {
      stream = new DeviceStream(this, id);
      this.streams.set(id, stream);
    }
    if (stream.viewers.size >= maxViewers) {
      // A tab in the background makes room: the hidden view that is open longest
      // ends ("hidden") and connects again when it is shown. Never a view of the
      // login that holds the device, whose lease would end with its last view.
      const { holder: holding } = stream.takeover;
      const hidden = [...stream.viewers].find(
        (other) => !other.visible && !(holding && other.holder === holding),
      );
      if (!hidden)
        throw Object.assign(Error("Too many views"), { code: "TOO_MANY_VIEWS" });
      stream.viewers.delete(hidden);
      hidden.viewer.end?.("hidden");
    }
    const entry = {
      viewer,
      holder,
      visible: false,
      unwatch: null,
      video: false,
      // The view's place in the video (device-video-stream.js).
      needsKey: true,
      asking: false,
      lostAt: null,
      askedAt: -Infinity,
      keyWait: this.keyFrameMs,
      parked: false,
      parkedUntil: 0,
    };
    stream.viewers.add(entry);
    viewer.state(stream.snapshot());
    stream.show(entry, true);
    stream.takeover.viewsChanged(stream.holders());
    // A view that ended (it made room, the live view closed) commands nothing more.
    const mine = () => {
      if (!holder || !stream.viewers.has(entry)) throw refusal("DEVICE_NOT_HOLDER", 403);
      return holder;
    };
    return {
      close: () => {
        if (!stream.viewers.has(entry)) return;
        stream.show(entry, false);
        stream.viewers.delete(entry);
        stream.takeover.viewsChanged(stream.holders());
        // A held lease keeps the stream for its grace; its end drops it then.
        if (!stream.viewers.size && !stream.takeover.holder) this.drop(stream);
      },
      visible: (shown) => stream.viewers.has(entry) && stream.show(entry, shown === true),
      video: (wanted) =>
        stream.viewers.has(entry) && stream.wants(entry, wanted === true),
      take: ({ move = false } = {}) => stream.takeover.take(mine(), { move }),
      handBack: () => stream.viewers.has(entry) && stream.takeover.handBack(mine()),
      // The login behind this view ended: what it holds is free at once ("left"),
      // without the grace a closed view gets. Another login's lease stays.
      leave: () => {
        if (holder && stream.takeover.holder === holder) stream.takeover.release("left");
      },
      extend: () => stream.takeover.extend(mine()),
      input: async (command) => stream.takeover.input(mine(), command, entry),
      // This view's finger leaves the screen (an input of its was refused).
      lift: () => stream.takeover.lift(entry),
    };
  }
  drop(stream) {
    stream.stop();
    if (this.streams.get(stream.id) === stream) this.streams.delete(stream.id);
  }
  /**
   * Ends every stream and takeover and tells the views, whose sockets then close.
   * For good: no view is taken afterwards.
   */
  close() {
    this.closed = true;
    this.unwatch();
    this.resets.clear();
    for (const stream of [...this.streams.values()]) {
      stream.takeover.release("shutdown");
      stream.stop();
      for (const entry of [...stream.viewers]) {
        stream.show(entry, false);
        entry.viewer.end?.();
      }
      stream.viewers.clear();
    }
    this.streams.clear();
  }
}

class DeviceStream {
  constructor(live, id) {
    Object.assign(this, { live, id });
    this.viewers = new Set();
    // The newest picture: its PNG, to compare the next with, and the frame as sent.
    this.image = null;
    this.frame = null;
    this.screen = null;
    this.seq = 0;
    this.timer = null;
    this.capturing = false;
    this.stopped = false;
    this.lastStart = -Infinity;
    this.lastEnd = -Infinity;
    this.lastTook = 0;
    this.unchanged = 0;
    // Since when a frame has waited for an empty queue.
    this.busySince = null;
    this.sent = null;
    // When the views last heard of a new size of the video, and the next telling.
    this.lastSized = -Infinity;
    this.sizeTimer = null;
    // How this device's screen is read (android-live-screen.js, ios-live-screen.js).
    this.strategy = screenFor(live.devices.platformOf(id), !!live.devices.isPhone?.(id));
    this.takeover = new DeviceTakeover(this);
    this.video = this.strategy.video(this);
  }
  device() {
    try {
      return this.live.devices.device(this.id);
    } catch {
      return null;
    }
  }
  /** `{ id, name }` of the device, or null once it is deleted. */
  named() {
    const device = this.device();
    return device && { id: device.id, name: device.name };
  }
  /**
   * The view's status of the device. Without `device` it is read from what the
   * device service knows in memory (DeviceService#status), which builds no view of
   * the device: every frame asks several times. `device` is a view already built.
   */
  status(device) {
    if (device === undefined) device = this.live.devices.status(this.id) ?? this.device();
    if (!device) return "gone";
    if (device.operation) return "busy";
    return device.state === "running" ? "live" : device.state;
  }
  /** The login sessions with a view open. */
  holders() {
    return new Set([...this.viewers].map((entry) => entry.holder).filter(Boolean));
  }
  snapshot() {
    const device = this.device();
    return {
      id: this.id,
      name: device?.name ?? "",
      platform: this.strategy.platform,
      keys: [...this.strategy.keys],
      driver: this.video.driver ?? null,
      status: this.status(device),
      failure: device?.failure ?? null,
      presence: device?.presence ?? null,
      screen: this.screen && { ...this.screen },
      frameMs: this.live.frameMs,
      control: this.takeover.snapshot(),
      takeoverRequests: device?.takeoverRequests ?? [],
    };
  }
  /** Sends the snapshot when it differs from the last one sent. */
  set() {
    const snapshot = this.snapshot();
    const text = JSON.stringify(snapshot);
    if (text === this.sent) return;
    this.sent = text;
    for (const { viewer } of [...this.viewers]) viewer.state(snapshot);
  }
  /** The devices changed: the state follows, and the capture starts or stops. */
  refresh() {
    if (this.stopped) return;
    const device = this.device();
    const status = this.status(device);
    if (status !== "live") {
      // The picture of an earlier run is nobody's to see.
      this.image = this.frame = this.screen = null;
      this.video.stop();
      // Nobody is told that a device that is being deleted is theirs again, and a
      // reset is told when it is over (DeviceLiveView#afterReset).
      const deleted = !device || device.operation === "delete";
      const reset = device?.operation === "reset";
      this.takeover.release(deleted ? "removed" : reset ? "reset" : "stopped");
    }
    this.set();
    if (status !== "gone") return this.videoChanged();
    // Dropped first: ending the views signals the devices again.
    const viewers = [...this.viewers];
    this.viewers.clear();
    this.live.drop(this);
    for (const entry of viewers) {
      entry.unwatch?.();
      entry.viewer.end?.("gone");
    }
  }
  /** A view became visible or hidden: it counts as a viewer only while visible. */
  show(entry, shown) {
    if (entry.visible === shown) return;
    entry.visible = shown;
    if (shown) {
      // Throws when the device is gone meanwhile; the refresh ends the view then.
      try {
        entry.unwatch = this.live.devices.watch(this.id);
      } catch {
        entry.unwatch = null;
      }
      this.joined(entry);
    } else {
      entry.unwatch?.();
      entry.unwatch = null;
      this.takeover.lift(entry);
      this.videoChanged();
    }
  }
  /** A view asks for video, or for pictures again. */
  wants(entry, wanted) {
    entry.video = wanted;
    if (entry.visible) this.joined(entry);
  }
  // A visible view is shown video when it asked for it and can get it, else the
  // newest picture at once and the ones that follow.
  joined(entry) {
    this.video.sync();
    if (this.video.serves(entry)) this.video.join(entry);
    else if (this.frame) entry.viewer.frame(this.frame);
    this.unchanged = 0;
    this.videoChanged();
  }
  /** The video started, ended or changed its views: the capture follows. */
  videoChanged() {
    this.video.sync();
    if (this.active()) this.wake();
    else this.pause();
  }
  /**
   * The video names the screen's size. It counts at once (the owner's input is
   * checked against it); the views are told at once too, and then at most every
   * `sizeMs`, however often the size changes.
   */
  sized(screen) {
    if (this.screen?.width === screen.width && this.screen?.height === screen.height)
      return;
    this.screen = screen;
    if (this.sizeTimer) return;
    const { timers, now, sizeMs } = this.live;
    const wait = this.lastSized + sizeMs - now();
    if (wait <= 0) {
      this.lastSized = now();
      return this.set();
    }
    this.sizeTimer = timers.setTimeout(() => {
      this.sizeTimer = null;
      this.lastSized = now();
      if (!this.stopped) this.set();
    }, wait);
    this.sizeTimer?.unref?.();
  }
  // Pictures are read while a visible view is shown pictures (never of an iPhone:
  // its screen has no picture without the video's driver).
  active() {
    return (
      !this.stopped &&
      this.strategy.pictures !== false &&
      [...this.viewers].some((entry) => entry.visible && !this.video.serves(entry)) &&
      this.status() === "live"
    );
  }
  // When the next frame may start: the cap from start to start, and a pause as long
  // as the last frame took.
  due() {
    const { frameMs, idleFrameMs, idleAfter } = this.live;
    const gap = this.unchanged >= idleAfter ? idleFrameMs : frameMs;
    return Math.max(this.lastStart + gap, this.lastEnd + this.lastTook);
  }
  schedule(ms) {
    const { timers } = this.live;
    timers.clearTimeout(this.timer);
    this.timer = timers.setTimeout(() => this.tick(), Math.max(0, ms));
    this.timer?.unref?.();
  }
  pause() {
    this.live.timers.clearTimeout(this.timer);
    this.timer = null;
  }
  /** Reads the next frame as soon as the rules above allow. */
  wake() {
    if (!this.active()) return this.pause();
    if (this.capturing || this.timer) return;
    this.schedule(this.due() - this.live.now());
  }
  /** The owner's input ran: the screen is read at the ordinary pace again. */
  woken() {
    this.unchanged = 0;
    if (!this.active() || this.capturing) return;
    this.schedule(this.due() - this.live.now());
  }
  async tick() {
    this.timer = null;
    if (!this.active() || this.capturing) return;
    const { devices, now } = this.live;
    // A tool call runs or waits: it goes first and this frame is dropped, until the
    // view has waited `patienceMs` for a gap; then one frame queues behind the calls.
    if (devices.quiet(this.id)) this.busySince = null;
    else {
      this.busySince ??= now();
      if (now() - this.busySince < this.live.patienceMs)
        return this.schedule(this.live.retryMs);
      this.busySince = null;
    }
    this.capturing = true;
    this.lastStart = now();
    try {
      const picture = await this.strategy.picture(this);
      if (picture) this.deliver(picture);
    } catch {
      // The device stopped or did not answer: the state says so, or the next frame.
    } finally {
      this.capturing = false;
      this.lastEnd = now();
      this.lastTook = this.lastEnd - this.lastStart;
      this.wake();
    }
  }
  /** A picture the strategy read: `{ image, width, height, mimeType }`. */
  deliver({ image, width, height, mimeType }) {
    // Read while the device ran; it may have stopped since.
    if (this.stopped || this.status() !== "live") return;
    if (this.image?.equals(image)) {
      this.unchanged++;
      return;
    }
    this.unchanged = 0;
    this.image = image;
    const screen = { width, height };
    const header = Buffer.from(JSON.stringify({ seq: ++this.seq, ...screen, mimeType }));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    this.frame = Buffer.concat([length, header, image]);
    if (this.screen?.width !== screen.width || this.screen?.height !== screen.height) {
      this.screen = screen;
      this.set();
    }
    for (const entry of [...this.viewers])
      if (entry.visible && !this.video.serves(entry)) entry.viewer.frame(this.frame);
  }
  stop() {
    this.stopped = true;
    this.video.stop();
    this.pause();
    this.live.timers.clearTimeout(this.sizeTimer);
    this.sizeTimer = null;
    this.image = this.frame = null;
  }
}
