// The video of a device in the owner's view (AGENTPIER-514): what the server sends
// (server/features/devices/device-video-stream.js) as pure rules, and a player that
// decodes it with WebCodecs onto a canvas. useDeviceStream.js feeds it.
//
// A video message starts with its kind; a picture frame of the same socket starts
// with 00 (the high byte of its header's length):
//
//   01, u32 width, u32 height     the session: the size of what follows
//   02, u64 0, bytes              the config packet: SPS and PPS, Annex B
//   03, u64 pts, bytes            a key frame, Annex B (pts in microseconds)
//   04, u64 pts, bytes            a delta frame
//
// The device encodes H.264 Baseline. The decoder is configured without a
// `description`, which makes it take Annex B, and gets the config packet in front
// of every key frame (measured in Chromium, Chrome and WebKit).

/** The kinds of a video message, by their first byte. */
export const VIDEO_KINDS = Object.freeze({
  1: "session",
  2: "config",
  3: "key",
  4: "delta",
});

/** Whether `buffer` (an ArrayBuffer of the stream) is video rather than a picture. */
export const isVideoMessage = (buffer) =>
  buffer instanceof ArrayBuffer &&
  buffer.byteLength > 0 &&
  new Uint8Array(buffer, 0, 1)[0] !== 0;

/**
 * One video message: `{ kind: "session", width, height }`, or `{ kind: "config" |
 * "key" | "delta", pts, data }` with `data` a Uint8Array. Null for anything else.
 */
export function parseVideoMessage(buffer) {
  if (!isVideoMessage(buffer)) return null;
  const view = new DataView(buffer);
  const kind = VIDEO_KINDS[view.getUint8(0)];
  if (kind === "session") {
    if (buffer.byteLength !== 9) return null;
    const [width, height] = [view.getUint32(1), view.getUint32(5)];
    return width > 0 && height > 0 && width <= 8192 && height <= 8192
      ? { kind, width, height }
      : null;
  }
  if (!kind || buffer.byteLength <= 9) return null;
  return {
    kind,
    pts: Number(view.getBigUint64(1)),
    data: new Uint8Array(buffer, 9),
  };
}

/** The NAL units of Annex B `bytes` (start codes of three or four bytes). */
export function nalUnits(bytes) {
  const units = [];
  let start = -1;
  for (let at = 0; at + 2 < bytes.length; at++) {
    if (bytes[at] !== 0 || bytes[at + 1] !== 0) continue;
    const code =
      bytes[at + 2] === 1 ? 3 : bytes[at + 2] === 0 && bytes[at + 3] === 1 ? 4 : 0;
    if (!code) continue;
    if (start >= 0) units.push(bytes.subarray(start, at));
    start = at + code;
    at += code - 1;
  }
  if (start >= 0) units.push(bytes.subarray(start));
  return units;
}

/**
 * The codec string of a config packet, from its sequence parameter set: `avc1.`
 * and profile, constraints and level in hex (`avc1.42c02a` for the pinned device).
 * Null when the packet holds no SPS.
 */
export function codecOf(config) {
  const sps = nalUnits(config).find((unit) => (unit[0] & 0x1f) === 7 && unit.length >= 4);
  if (!sps) return null;
  return `avc1.${[sps[1], sps[2], sps[3]].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Whether this page can decode video at all: WebCodecs exists only in a secure
 * context (HTTPS or localhost) and not in every browser. Whether it decodes the
 * device's stream is asked when its config packet is there (the player's
 * `isConfigSupported`); a view that cannot is shown pictures.
 */
export const canDecodeVideo = (scope = globalThis) =>
  scope.isSecureContext === true &&
  typeof scope.VideoDecoder === "function" &&
  typeof scope.EncodedVideoChunk === "function";

const same = (a, b) =>
  !!a && !!b && a.length === b.length && a.every((byte, index) => byte === b[index]);
// Frames that wait for the decoder before the player gives up on keeping pace and
// starts anew at a key frame: two seconds of the stream.
const maxQueue = 60;
/**
 * How long a player that asked for a key frame waits before it asks again: the
 * pace at which the server takes such requests from one view.
 */
export const STALL_RETRY_MS = 2000;

/**
 * Decodes the video messages of one connection onto a canvas.
 *
 * - `push(message)` takes a parsed message; messages are handled in order.
 * - `attach(canvas)` names the canvas (or null); a frame decoded before is drawn
 *   as soon as there is one.
 * - `onFrame({ width, height })` hears the first frame drawn, and every change of
 *   its size; `onError()` hears once that this page cannot decode the stream (the
 *   configuration is not supported, or the decoder failed): the view then asks for
 *   pictures. `onStall()` hears that the decoder fell behind: frames are skipped
 *   until the next key frame, which the view asks for, and again every
 *   STALL_RETRY_MS while none came.
 * - `reset()` forgets what was decoded (the device stopped); `close()` ends it.
 */
export class DeviceVideoPlayer {
  constructor({ onFrame, onError, onStall, scope = globalThis }) {
    Object.assign(this, { onFrame, onError, onStall, scope });
    this.canvas = null;
    this.decoder = null;
    this.config = null;
    this.waitingKey = true;
    this.failed = false;
    this.closed = false;
    this.size = null;
    // A decoded frame that waits for the canvas.
    this.held = null;
    this.work = Promise.resolve();
    // Counts the resets: what was asked of the browser for an earlier stream is
    // not used for the next one.
    this.generation = 0;
    // Asks for a key frame again while the one that was asked for has not come.
    this.stallTimer = null;
  }
  attach(canvas) {
    this.canvas = canvas || null;
    if (this.canvas && this.held) {
      const frame = this.held;
      this.held = null;
      this.#draw(frame);
    }
  }
  push(message) {
    if (!message || this.failed || this.closed) return;
    this.work = this.work.then(() => this.#handle(message)).catch(() => this.#fail());
  }
  #fail() {
    if (this.failed || this.closed) return;
    this.failed = true;
    this.#end();
    this.onError?.();
  }
  // The decoder waits for a key frame the view asks for. The server may not
  // grant a request (it bounds how often a view asks, without a word), so the
  // view asks again every STALL_RETRY_MS until a key frame came.
  #stalled() {
    this.#caughtUp();
    this.onStall?.();
    const { setTimeout: later = setTimeout } = this.scope;
    this.stallTimer = later(() => {
      this.stallTimer = null;
      if (!this.closed && !this.failed && this.waitingKey) this.#stalled();
    }, STALL_RETRY_MS);
  }
  #caughtUp() {
    const { clearTimeout: cancel = clearTimeout } = this.scope;
    if (this.stallTimer !== null) cancel(this.stallTimer);
    this.stallTimer = null;
  }
  #end() {
    this.#caughtUp();
    try {
      if (this.decoder && this.decoder.state !== "closed") this.decoder.close();
    } catch {
      // Closed already.
    }
    this.decoder = null;
    this.held?.close?.();
    this.held = null;
  }
  #draw(frame) {
    if (this.closed) return frame.close?.();
    const { canvas } = this;
    const [width, height] = [frame.displayWidth, frame.displayHeight];
    if (!canvas) {
      // The view renders its canvas once it hears of the first frame.
      this.held?.close?.();
      this.held = frame;
    } else {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      canvas.getContext("2d").drawImage(frame, 0, 0);
      frame.close?.();
    }
    if (this.size?.width !== width || this.size?.height !== height) {
      this.size = { width, height };
      this.onFrame?.({ width, height });
    }
  }
  async #configure(data) {
    // The encoder restarted with the parameters it had: the decoder goes on.
    if (this.decoder?.state === "configured" && same(this.config, data)) return;
    const codec = codecOf(data);
    const { VideoDecoder } = this.scope;
    const init = { codec, optimizeForLatency: true };
    const { generation } = this;
    const supported = codec && (await VideoDecoder.isConfigSupported(init)).supported;
    // Closed, failed or reset while the browser was asked: this config packet
    // belongs to a stream that is over.
    if (this.closed || this.failed || this.generation !== generation) return;
    if (!supported) return this.#fail();
    this.#end();
    this.config = data.slice();
    this.waitingKey = true;
    this.decoder = new VideoDecoder({
      output: (frame) => this.#draw(frame),
      error: () => this.#fail(),
    });
    this.decoder.configure(init);
  }
  async #handle(message) {
    if (this.failed || this.closed) return;
    if (message.kind === "session") return;
    if (message.kind === "config") return this.#configure(message.data);
    const { decoder } = this;
    if (!decoder || decoder.state !== "configured") return;
    const key = message.kind === "key";
    if (!key && this.waitingKey) return;
    if (!key && decoder.decodeQueueSize > maxQueue) {
      this.waitingKey = true;
      this.#stalled();
      return;
    }
    let data = message.data;
    if (key) {
      // The parameter sets in band, in front of the key frame.
      data = new Uint8Array(this.config.length + message.data.length);
      data.set(this.config);
      data.set(message.data, this.config.length);
      this.waitingKey = false;
      this.#caughtUp();
    }
    decoder.decode(
      new this.scope.EncodedVideoChunk({
        type: key ? "key" : "delta",
        timestamp: message.pts,
        data,
      }),
    );
  }
  /** Forgets the stream so far: the next one starts with its own config and key frame. */
  reset() {
    this.generation++;
    this.#end();
    this.config = this.size = null;
    this.waitingKey = true;
  }
  close() {
    this.closed = true;
    this.#end();
  }
}
