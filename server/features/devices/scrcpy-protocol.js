import { randomInt } from "node:crypto";

/*
 * The wire format of scrcpy's server, version 5.0.1, as AgentPier speaks it
 * (AGENTPIER-514, AGENTPIER-510). Everything here is pure: what to start on the
 * device, the bytes of the messages AgentPier sends, and parsers for what the
 * server sends. scrcpy-session.js runs it on sockets.
 *
 * The protocol is internal to scrcpy and has no compatibility promise: the server
 * refuses a client that names another version, and the layout below was read from
 * the 5.0.1 source (doc/develop.md, Streamer.java, ControlMessageReader.java,
 * DeviceMessageWriter.java) and checked against a running server on the pinned
 * emulator (2026-11-28). The file in android-manifest.js, SCRCPY_VERSION and this
 * module change together.
 *
 * The server is started with `tunnel_forward=true`: it listens once on the abstract
 * socket `scrcpy_<scid as 8 hex digits>` and accepts the video socket first, then
 * the control socket (only the control socket with `video=false`). One server
 * serves one client; AgentPier shares its video between views itself.
 *
 *   first socket:   1 byte 00, then 64 bytes device name (NUL padded)
 *   video socket:   4 bytes codec id ("h264"), then packets
 *   session packet: 12 bytes: u32 flags (bit 31 set), u32 width, u32 height;
 *                   sent at the start and whenever the capture restarts
 *   media packet:   u64 (bit 62: config packet, bit 61: key frame, bits 60..0: PTS
 *                   in microseconds), u32 size, then `size` bytes of Annex B H.264
 *
 * All numbers are big-endian. A session packet and a media packet are told apart by
 * bit 7 of their first byte.
 *
 * Control messages (client to device) and device messages are listed with their
 * encoders and the parser below.
 */
export const SCRCPY_VERSION = "5.0.1";
/** Where the server file lies on a device. A reset of the device removes it. */
export const SCRCPY_REMOTE = "/data/local/tmp/agentpier-scrcpy-server.jar";
/** A larger media packet ends the session: a key frame of the screen is far smaller. */
export const MAX_PACKET_BYTES = 2 * 2 ** 20;
/** A session whose screen is larger than this on a side is not believed. */
export const MAX_SCREEN = 8192;
// The server's own bound of one control or device message (256 KiB), less the
// fields before the text: type, sequence, paste flag and length.
export const MAX_CLIPBOARD_BYTES = 262144 - 14;
const MAX_DEVICE_TEXT = 262144;

const protocolError = (detail) =>
  Object.assign(Error(`scrcpy protocol: ${detail}`), { code: "SCRCPY_PROTOCOL" });

/** A new server id: 31 random bits, never zero. */
export const newScid = (random = randomInt) => random(1, 0x7fffffff);
/** The abstract socket of the server started with `scid`. */
export const socketName = (scid) => `scrcpy_${scid.toString(16).padStart(8, "0")}`;

/**
 * The one string `adb shell` gets to start the server. Every word is built here from
 * fixed text, the version and a number; nothing of a caller's reaches it.
 *
 * - `cleanup=false`: the server would otherwise delete its own file and restore
 *   device settings when it ends.
 * - `power_on=false`: it would otherwise press POWER when it starts.
 * - `clipboard_autosync=false`: it would otherwise send every change of the
 *   device's clipboard to its client.
 * - `audio=false`; no `stay_awake` and no `max_size`: the device keeps its own
 *   behaviour and the video its own size, so a touch position needs no scaling.
 * - With video: H.264 at 4 Mbit/s and at most 30 frames a second. Without
 *   (`video=false`) only the control socket exists.
 */
export function serverCommand({ scid, video }) {
  if (!Number.isInteger(scid) || scid < 1 || scid > 0x7fffffff)
    throw TypeError("A scrcpy server id is 31 bits.");
  const options = [
    `scid=${scid.toString(16)}`,
    "log_level=info",
    "tunnel_forward=true",
    "audio=false",
    "control=true",
    "cleanup=false",
    "power_on=false",
    "clipboard_autosync=false",
    ...(video
      ? ["video_codec=h264", "video_bit_rate=4000000", "max_fps=30"]
      : ["video=false"]),
  ];
  return (
    `CLASSPATH=${SCRCPY_REMOTE} app_process / com.genymobile.scrcpy.Server ` +
    `${SCRCPY_VERSION} ${options.join(" ")}`
  );
}

/** The Android key codes of the keys the device tools know (device-input.js KEYS). */
export const KEYCODES = Object.freeze({
  back: 4,
  home: 3,
  enter: 66,
  tab: 61,
  delete: 67,
  app_switch: 187,
  menu: 82,
  power: 26,
  volume_up: 24,
  volume_down: 25,
  dpad_up: 19,
  dpad_down: 20,
  dpad_left: 21,
  dpad_right: 22,
  dpad_center: 23,
  escape: 111,
  search: 84,
});

/** The actions of a touch and of a key, as the messages carry them. */
export const TOUCH = Object.freeze({ down: 0, up: 1, move: 2 });
export const KEY = Object.freeze({ down: 0, up: 1 });

/**
 * Inject touch (type 2, 32 bytes): action u8, pointer id i64, x i32, y i32, screen
 * width u16, height u16, pressure u16 (ffff, 0 on up), action button i32, buttons
 * i32. `screen` must be the size of the current video session: the server drops a
 * touch for any other size without a word.
 */
export function touchMessage(action, x, y, screen) {
  const bytes = Buffer.alloc(32);
  bytes[0] = 2;
  bytes[1] = action;
  bytes.writeBigInt64BE(0n, 2);
  bytes.writeInt32BE(x, 10);
  bytes.writeInt32BE(y, 14);
  bytes.writeUInt16BE(screen.width, 18);
  bytes.writeUInt16BE(screen.height, 20);
  bytes.writeUInt16BE(action === TOUCH.up ? 0 : 0xffff, 22);
  return bytes;
}

/** Inject keycode (type 0, 14 bytes): action u8, keycode i32, repeat i32, meta i32. */
export function keyMessage(action, keycode) {
  const bytes = Buffer.alloc(14);
  bytes[1] = action;
  bytes.writeInt32BE(keycode, 2);
  return bytes;
}

/** `text` as UTF-8 of at most `max` bytes, cut at a character boundary. */
export function utf8(text, max) {
  const bytes = Buffer.from(String(text), "utf8");
  if (bytes.length <= max) return bytes;
  let end = max;
  // Never inside a character: continuation bytes are 10xxxxxx.
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end);
}

/**
 * Set clipboard (type 9): sequence u64, paste u8, length u32, UTF-8. With `paste`
 * the server presses PASTE afterwards; with a `sequence` other than 0 it answers
 * with an acknowledgement that carries it.
 */
export function setClipboardMessage(text, { paste = false, sequence = 0n } = {}) {
  const raw = utf8(text, MAX_CLIPBOARD_BYTES);
  const bytes = Buffer.alloc(14 + raw.length);
  bytes[0] = 9;
  bytes.writeBigUInt64BE(BigInt(sequence), 1);
  bytes[9] = paste ? 1 : 0;
  bytes.writeUInt32BE(raw.length, 10);
  raw.copy(bytes, 14);
  return bytes;
}

/**
 * Get clipboard (type 8, copy key u8 0: no key is pressed). The server answers with
 * a clipboard message, or with nothing while the device's clipboard holds no text.
 */
export const getClipboardMessage = () => Buffer.from([8, 0]);

/**
 * Reset video (type 17): the encoder restarts, so a session packet, a config packet
 * and a key frame follow (within about 100 ms on the pinned emulator).
 */
export const resetVideoMessage = () => Buffer.from([17]);

// Bytes as they arrive, taken in the pieces a parser asks for.
class Bytes {
  constructor() {
    this.chunks = [];
    this.size = 0;
  }
  add(chunk) {
    if (!chunk.length) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
  }
  /** The next `count` bytes, or null while fewer are there. */
  take(count) {
    if (this.size < count) return null;
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    const rest = all.subarray(count);
    this.chunks = rest.length ? [rest] : [];
    this.size = rest.length;
    return all.subarray(0, count);
  }
}

// What both sockets may start with: the dummy byte and the device's name.
function* preamble(bytes, meta) {
  if (!meta) return;
  let dummy;
  while (!(dummy = bytes.take(1))) yield;
  if (dummy[0] !== 0) throw protocolError("the first byte is not zero");
  let name;
  while (!(name = bytes.take(64))) yield;
  const end = name.indexOf(0);
  return name.subarray(0, end < 0 ? 64 : end).toString("utf8");
}

// A parser that is fed chunks and hands out the events its generator produces.
class Parser {
  constructor() {
    this.bytes = new Bytes();
    this.events = [];
    this.steps = this.parse();
    this.failed = null;
  }
  /**
   * Takes `chunk` and returns the events it completes. Throws (code
   * SCRCPY_PROTOCOL) for bytes that are not the protocol, and again on every later
   * call: nothing after them can be trusted.
   */
  push(chunk) {
    if (this.failed) throw this.failed;
    this.bytes.add(chunk);
    try {
      this.steps.next();
    } catch (error) {
      this.failed = error;
      throw error;
    }
    return this.events.splice(0);
  }
}

/**
 * The video socket: `push(chunk)` returns
 *
 *   { type: "device", name }                 with `meta` (the first socket)
 *   { type: "codec", id }                    always "h264"
 *   { type: "session", width, height }
 *   { type: "config", data }                 SPS and PPS, Annex B
 *   { type: "frame", key, pts, data }        `pts` in microseconds, a BigInt
 *
 * `data` is a copy, so it may be kept. A packet over MAX_PACKET_BYTES, an empty one,
 * a session with a side of 0 or over MAX_SCREEN and another codec are errors.
 */
export class VideoParser extends Parser {
  constructor({ meta = true } = {}) {
    super();
    this.meta = meta;
  }
  *parse() {
    const { bytes, events } = this;
    const name = yield* preamble(bytes, this.meta);
    if (this.meta) events.push({ type: "device", name });
    let codec;
    while (!(codec = bytes.take(4))) yield;
    const id = codec.toString("latin1");
    if (id !== "h264") throw protocolError("the video is not H.264");
    events.push({ type: "codec", id });
    for (;;) {
      let head;
      while (!(head = bytes.take(12))) yield;
      if (head[0] & 0x80) {
        const [width, height] = [head.readUInt32BE(4), head.readUInt32BE(8)];
        if (!width || !height || width > MAX_SCREEN || height > MAX_SCREEN)
          throw protocolError("a session of an impossible size");
        events.push({ type: "session", width, height });
        continue;
      }
      const size = head.readUInt32BE(8);
      if (!size || size > MAX_PACKET_BYTES)
        throw protocolError("a packet of an impossible size");
      let data;
      while (!(data = bytes.take(size))) yield;
      data = Buffer.from(data);
      if (head[0] & 0x40) events.push({ type: "config", data });
      else
        events.push({
          type: "frame",
          key: !!(head[0] & 0x20),
          pts: head.readBigUInt64BE(0) & ((1n << 61n) - 1n),
          data,
        });
    }
  }
}

/**
 * The control socket, device to client: `push(chunk)` returns
 *
 *   { type: "device", name }                 with `meta` (a control-only server)
 *   { type: "clipboard", text }              type 0: length u32, UTF-8
 *   { type: "ack", sequence }                type 1: sequence u64 (a BigInt)
 *
 * A UHID output message (type 2: id u16, length u16, data) is read and dropped;
 * AgentPier creates no such device. Any other type is an error.
 */
export class DeviceMessageParser extends Parser {
  constructor({ meta = false } = {}) {
    super();
    this.meta = meta;
  }
  *parse() {
    const { bytes, events } = this;
    const name = yield* preamble(bytes, this.meta);
    if (this.meta) events.push({ type: "device", name });
    const take = function* (count) {
      let taken;
      while (!(taken = bytes.take(count))) yield;
      return taken;
    };
    for (;;) {
      const [type] = yield* take(1);
      if (type === 0) {
        const length = (yield* take(4)).readUInt32BE(0);
        if (length > MAX_DEVICE_TEXT) throw protocolError("a clipboard too large");
        events.push({ type: "clipboard", text: (yield* take(length)).toString("utf8") });
      } else if (type === 1) {
        events.push({ type: "ack", sequence: (yield* take(8)).readBigUInt64BE(0) });
      } else if (type === 2) {
        const length = (yield* take(4)).readUInt16BE(2);
        yield* take(length);
      } else throw protocolError("an unknown device message");
    }
  }
}
