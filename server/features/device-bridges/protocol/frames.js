import {
  CHANNEL_KINDS,
  HEADER_BYTES,
  LIMITS,
  MAX_CHANNEL,
  STREAMS,
} from "./constants.js";

// Required fields per message type; a key ending in "?" is optional. Unknown
// fields are allowed (an `open` carries its kind's own fields), and every message
// may carry a request `id`. There is no schema library on purpose: the client is
// a single bundled file.
export const MESSAGES = Object.freeze({
  open: { ch: "channel", kind: "kind" },
  opened: { ch: "channel" },
  refused: { ch: "channel", code: "code", "detail?": "string" },
  credit: { ch: "channel", stream: "stream", bytes: "credit" },
  eof: { ch: "channel", stream: "stream" },
  exit: { ch: "channel", code: "integer|null", signal: "string|null" },
  close: { ch: "channel", "code?": "code" },
  answer: { id: "id" },
  failed: { id: "id", code: "code", "detail?": "string" },
  hello: {
    protocol: "major",
    "hash?": "string",
    "url?": "string",
    "name?": "string",
    "os?": "string",
    "arch?": "string",
    "node?": "string",
    "autoUpdate?": "boolean",
    "update?": "object",
    "capabilities?": "object",
  },
  welcome: { bridgeId: "string", protocol: "major" },
  // The client's own heartbeat, sent as a request: Node's WebSocket answers the
  // server's pings but cannot see them, so without an answer it would never notice
  // a link that died silently (a laptop asleep, a dropped network).
  ping: {},
  // Stable across protocol majors, so an outdated bridge can always catch up.
  // `manual`: the owner asked for it (it runs with auto-update off); `force`: the
  // owner tries a hash again that failed on that bridge.
  update: { hash: "string", url: "string", "manual?": "boolean", "force?": "boolean" },
  phones: { list: "array" },
  // What the bridge can do changed after its hello (adb set up after a download).
  capabilities: { capabilities: "object" },
  "blob.has": { id: "id", sha256: "sha256" },
  // The iOS Simulators a bridge on a Mac finds (client/ios/simulator-tracker.js).
  simulators: { list: "array" },
  // The iPhones plugged into a bridge's Mac (client/ios/iphone-tracker.js).
  iphones: { list: "array" },
  // What AgentPier asks a bridge's simulators (client/ios/ios-channels.js).
  "ios.create": { id: "id", name: "string", deviceType: "string", runtime: "string" },
  "ios.boot": { id: "id", udid: "string" },
  "ios.shutdown": { id: "id", udid: "string" },
  "ios.erase": { id: "id", udid: "string" },
  "ios.delete": { id: "id", udid: "string" },
  "ios.launch": { id: "id", udid: "string", bundleId: "string" },
  "ios.terminate": { id: "id", udid: "string", bundleId: "string" },
  "ios.openurl": { id: "id", udid: "string", url: "string" },
  "ios.apps": { id: "id", udid: "string", "all?": "boolean" },
  "ios.install": { id: "id", udid: "string", blob: "sha256" },
  "ios.push": {
    id: "id",
    udid: "string",
    bundleId: "string",
    path: "string",
    blob: "sha256",
  },
  // WebDriverAgent on the bridge (client/ios/wda-ops.js); pixels, checked again there.
  // `target` is "simulator" (the default) or "iphone" (client/ios/ios-router.js).
  "ios.prepare": { id: "id", "retry?": "boolean", "target?": "string" },
  // The owner's settings in AgentPier, written to the bridge's config: the simulator
  // apps switch (client/ios/ios.js) and the Apple team for iPhones (a team id, or
  // null for none; client/ios/iphones.js). A message names one or both.
  "ios.settings": { id: "id", "apps?": "boolean", "team?": "string|null" },
  "ios.ui.screen": { id: "id", udid: "string" },
  "ios.ui.tap": {
    id: "id",
    udid: "string",
    x: "number",
    y: "number",
    "long?": "boolean",
  },
  "ios.ui.swipe": {
    id: "id",
    udid: "string",
    from: "object",
    to: "object",
    ms: "integer",
  },
  "ios.ui.type": { id: "id", udid: "string", text: "string" },
  "ios.ui.key": { id: "id", udid: "string", key: "string" },
  // The owner forgot an iPhone: the bridge ends and removes AgentPier's UI driver
  // app on it, nothing else (devices/iphone-source.js).
  "ios.forget": { id: "id", udid: "string" },
});

const integer = (value, min, max) =>
  Number.isInteger(value) && value >= min && value <= max;
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const CHECKS = {
  channel: (value) => integer(value, 1, MAX_CHANNEL),
  stream: (value) => STREAMS.includes(value),
  kind: (value) => CHANNEL_KINDS.includes(value),
  credit: (value) => integer(value, 1, LIMITS.windowBytes),
  id: (value) => integer(value, 1, Number.MAX_SAFE_INTEGER),
  major: (value) => integer(value, 0, 1000),
  code: (value) => typeof value === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(value),
  sha256: (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value),
  string: (value) => typeof value === "string",
  boolean: (value) => typeof value === "boolean",
  number: Number.isFinite,
  integer: Number.isInteger,
  object,
  array: Array.isArray,
  "integer|null": (value) => value === null || Number.isInteger(value),
  "string|null": (value) => value === null || typeof value === "string",
};

export function protocolError(detail) {
  return Object.assign(new Error(`Device bridge protocol error: ${detail}`), {
    code: "PROTOCOL",
    detail,
  });
}

/** An error with a stable code (and an optional short detail) for callers and the wire. */
export function bridgeError(code, detail) {
  return Object.assign(new Error(detail ? `${code}: ${detail}` : code), {
    code,
    ...(detail ? { detail } : {}),
  });
}

/** Throws `{ code: "PROTOCOL" }` unless `message` fits its type's field table. */
export function checkControl(message) {
  if (!object(message)) throw protocolError("a control message must be an object");
  const { t } = message;
  if (typeof t !== "string" || !Object.hasOwn(MESSAGES, t))
    throw protocolError(`unknown message type ${JSON.stringify(t)?.slice(0, 40)}`);
  const fields = { "id?": "id", ...MESSAGES[t] };
  for (const [key, type] of Object.entries(fields)) {
    const optional = key.endsWith("?");
    const name = optional ? key.slice(0, -1) : key;
    if (!Object.hasOwn(message, name) || message[name] === undefined) {
      if (optional) continue;
      throw protocolError(`${t} needs ${name}`);
    }
    if (!CHECKS[type](message[name])) throw protocolError(`${t}.${name} is not ${type}`);
  }
  return message;
}

export function parseControl(text) {
  if (typeof text !== "string") throw protocolError("a control frame must be text");
  if (Buffer.byteLength(text) > LIMITS.controlBytes)
    throw protocolError("control frame over the limit");
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    throw protocolError("control frame is not JSON");
  }
  return checkControl(message);
}

export function encodeControl(message) {
  checkControl(message);
  const text = JSON.stringify(message);
  if (Buffer.byteLength(text) > LIMITS.controlBytes)
    throw protocolError("control frame over the limit");
  return text;
}

function bytesOf(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (ArrayBuffer.isView(value))
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return null;
}

export function encodeData(channel, stream, payload) {
  const bytes = bytesOf(payload);
  if (!CHECKS.channel(channel)) throw protocolError("bad channel");
  if (!CHECKS.stream(stream)) throw protocolError("bad stream");
  if (!bytes) throw protocolError("a payload must be bytes");
  if (bytes.length > LIMITS.frameBytes) throw protocolError("payload over the limit");
  const frame = Buffer.allocUnsafe(HEADER_BYTES + bytes.length);
  frame.writeUInt32BE(channel, 0);
  frame.writeUInt8(stream, 4);
  bytes.copy(frame, HEADER_BYTES);
  return frame;
}

/**
 * `payload` is a view into `frame`, not a copy; the channel copies what it keeps.
 *
 * A data frame is at most HEADER_BYTES + LIMITS.frameBytes (65541) bytes and a
 * control frame at most LIMITS.controlBytes, so the server's WebSocket sets
 * `maxPayload` to the larger of the two (bridge-websocket.js BRIDGE_MAX_PAYLOAD); a
 * larger message is refused by `ws` before it is buffered. Node's WebSocket client has no such
 * option; the client relies on the server never sending more.
 */
export function decodeData(frame) {
  const bytes = bytesOf(frame);
  if (!bytes) throw protocolError("a data frame must be binary");
  if (bytes.length < HEADER_BYTES) throw protocolError("data frame too short");
  if (bytes.length > HEADER_BYTES + LIMITS.frameBytes)
    throw protocolError("payload over the limit");
  const channel = bytes.readUInt32BE(0);
  const stream = bytes.readUInt8(4);
  if (!CHECKS.channel(channel)) throw protocolError("bad channel");
  if (!CHECKS.stream(stream)) throw protocolError("bad stream");
  return { channel, stream, payload: bytes.subarray(HEADER_BYTES) };
}
