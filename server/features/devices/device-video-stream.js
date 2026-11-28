/*
 * The video of one device for the owner's views (AGENTPIER-514): one scrcpy video
 * session (device-scrcpy.js) while at least one visible view asked for video,
 * shared by every such view, beside the picture stream of device-live-view.js.
 *
 * - The session runs beside the device's queue and is no use of the device: a
 *   device that is only watched still stops after its hour (DeviceService#sweep).
 * - It starts when the first visible view wants video and ends with the last one
 *   (a hidden view wants none), when the device no longer runs, and with the
 *   stream. A session that does not start, or ends by itself, is tried again after
 *   `retryMs`; meanwhile every view gets pictures.
 * - Every view gets the session's size and the config packet as they come. Frames
 *   start for a view with a key frame: a view that joins a running session gets
 *   the size and config known so far and asks for a key frame, and so does a view
 *   that could not take a packet (its socket's backlog is full: the packet is
 *   dropped for it, never queued). Asking restarts the encoder for everyone
 *   (RESET_VIDEO; the encoder's own key frames come only about every 20 s), so the
 *   requests of all views are one, at most every `keyFrameMs`.
 *
 * A view takes video as binary messages (`viewer.video(bytes)`, false when it was
 * dropped). Their first byte is never 0, which is what a picture frame starts with
 * (the high byte of its header's length):
 *
 *   01, u32 width, u32 height            the session: the size of what follows
 *   02, u64 0, bytes                     the config packet (SPS and PPS, Annex B)
 *   03, u64 pts, bytes                   a key frame (Annex B; pts in microseconds)
 *   04, u64 pts, bytes                   a delta frame
 */
export const VIDEO = Object.freeze({ session: 1, config: 2, key: 3, delta: 4 });

/** The message of a session of `width` by `height`. */
export function sessionMessage(width, height) {
  const bytes = Buffer.alloc(9);
  bytes[0] = VIDEO.session;
  bytes.writeUInt32BE(width, 1);
  bytes.writeUInt32BE(height, 5);
  return bytes;
}
/** The message of a config packet or a frame: `kind` of VIDEO, `pts` a BigInt. */
export function packetMessage(kind, pts, data) {
  const head = Buffer.alloc(9);
  head[0] = kind;
  head.writeBigUInt64BE(pts, 1);
  return Buffer.concat([head, data]);
}

export class DeviceVideo {
  /** `stream` is the DeviceStream of device-live-view.js. */
  constructor(stream) {
    this.stream = stream;
    this.live = stream.live;
    // What identifies the session that is starting or up; its events count.
    this.current = null;
    /** The session once it is up (scrcpy-session.js), for the owner's input. */
    this.session = null;
    // Whether a view that wants video gets it now (the file is installed, the
    // device runs, no retry is waited for), as of the last sync().
    this.usable = false;
    this.retryAt = -Infinity;
    this.retryTimer = null;
    this.sizeBytes = null;
    this.configBytes = null;
    this.lastReset = -Infinity;
    this.keyTimer = null;
  }
  /** Whether `entry` is shown video rather than pictures. */
  serves(entry) {
    return entry.visible && entry.video && this.usable;
  }
  #viewers() {
    return [...this.stream.viewers].filter((entry) => this.serves(entry));
  }
  /** The views or the device changed: the session starts or ends accordingly. */
  sync() {
    const { live, stream } = this;
    const asked = [...stream.viewers].some((entry) => entry.visible && entry.video);
    const before = this.usable;
    this.usable =
      asked &&
      !stream.stopped &&
      stream.status() === "live" &&
      live.now() >= this.retryAt &&
      live.scrcpy.available(stream.id);
    // Views that were shown video are shown pictures now: the next one is sent to
    // them even when the screen did not change since the last one.
    if (before && !this.usable) stream.image = null;
    if (this.usable && !this.current) this.#open();
    else if (!this.usable && this.current) this.#close();
  }
  #open() {
    const attempt = {};
    this.current = attempt;
    this.live.scrcpy
      .openVideo(this.stream.id, {
        onVideo: (event) => this.current === attempt && this.#event(event),
        onEnd: () => this.#lost(attempt),
      })
      .then(
        (session) => {
          if (this.current === attempt) this.session = session;
        },
        () => this.#lost(attempt),
      );
  }
  #forget() {
    this.live.timers.clearTimeout(this.keyTimer);
    this.keyTimer = null;
    this.current = this.session = this.sizeBytes = this.configBytes = null;
    this.lastReset = -Infinity;
    for (const entry of this.stream.viewers) entry.needsKey = true;
  }
  #close() {
    this.stream.takeover.lift();
    this.#forget();
    this.live.scrcpy.closeVideo(this.stream.id);
  }
  // The session did not start or ended by itself: pictures until the next try.
  #lost(attempt) {
    if (this.current !== attempt) return;
    const { live, stream } = this;
    stream.takeover.lift();
    this.#forget();
    this.retryAt = live.now() + live.videoRetryMs;
    live.timers.clearTimeout(this.retryTimer);
    this.retryTimer = live.timers.setTimeout(() => {
      this.retryTimer = null;
      stream.videoChanged();
    }, live.videoRetryMs);
    this.retryTimer?.unref?.();
    stream.videoChanged();
  }
  // One packet to one view; a view that cannot take it starts anew at a key frame.
  #send(entry, bytes) {
    if (entry.viewer.video?.(bytes)) return true;
    entry.needsKey = true;
    this.#needKey();
    return false;
  }
  #event(event) {
    const { stream } = this;
    if (event.type === "session") {
      this.sizeBytes = sessionMessage(event.width, event.height);
      stream.sized({ width: event.width, height: event.height });
      for (const entry of this.#viewers()) this.#send(entry, this.sizeBytes);
    } else if (event.type === "config") {
      this.configBytes = packetMessage(VIDEO.config, 0n, event.data);
      for (const entry of this.#viewers()) this.#send(entry, this.configBytes);
    } else if (event.type === "frame") {
      const bytes = packetMessage(
        event.key ? VIDEO.key : VIDEO.delta,
        event.pts,
        event.data,
      );
      for (const entry of this.#viewers()) {
        if (entry.needsKey && !event.key) continue;
        if (this.#send(entry, bytes) && event.key) entry.needsKey = false;
      }
    }
  }
  /** `entry` became a view of the video: it starts at the next key frame. */
  join(entry) {
    entry.needsKey = true;
    if (!this.current || !this.serves(entry)) return;
    for (const bytes of [this.sizeBytes, this.configBytes])
      if (bytes && !this.#send(entry, bytes)) return;
    // A session that is still starting begins with a key frame by itself.
    if (this.sizeBytes) this.#needKey();
  }
  // A view needs a key frame: one reset for all of them, at most every keyFrameMs.
  #needKey() {
    const { live } = this;
    if (this.keyTimer || !this.session) return;
    const wait = this.lastReset + live.keyFrameMs - live.now();
    const reset = () => {
      this.keyTimer = null;
      if (!this.session || !this.#viewers().some((entry) => entry.needsKey)) return;
      this.lastReset = live.now();
      try {
        this.session.resetVideo();
      } catch {
        // The session ended; its end is heard.
      }
    };
    if (wait <= 0) return reset();
    this.keyTimer = live.timers.setTimeout(reset, wait);
    this.keyTimer?.unref?.();
  }
  /** The device no longer runs, or the stream ends: no session, and no wait for a retry. */
  stop() {
    this.live.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryAt = -Infinity;
    this.usable = false;
    if (this.current) this.#close();
  }
}
