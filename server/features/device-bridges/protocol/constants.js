// The device bridge wire protocol, shared by the server and the bundled client.
//
// One WebSocket carries everything:
// - Text frames are JSON control messages `{ t, id?, ... }`. `id` is a request id
//   (positive integer); the answer repeats it as `{ t: "answer", id, ... }` or
//   `{ t: "failed", id, code, detail? }`.
// - Binary frames are channel data: `[u32 BE channel][u8 stream]` and then at most
//   64 KiB of payload. Stream 0 is data or stdout, 1 is stderr and 2 is stdin.
// - Channels are opened by the server with odd numbers from 1 upwards; the client
//   never opens channels in stage 1 (it would use even numbers). At most 256 are
//   open per link. `{t:"open"}` is answered by `{t:"opened"}` or `{t:"refused"}`;
//   `credit`, `eof`, `exit` and `close` follow.
// - Flow control: each direction of each (channel, stream) starts with a 256 KiB
//   window. A sender stops at 0; the receiver grants credit only once its consumer
//   took the bytes. Control frames ignore windows. Data frames are sent round-robin
//   per channel while the socket buffers at most 1 MiB.
// - Close codes: see CLOSE. 4408 is the server's reason for terminating a socket
//   that missed its heartbeat, so the client sees 1006.

export const PROTOCOL_MAJOR = 1;

// The server accepts majors [PROTOCOL_MAJOR - 1, PROTOCOL_MAJOR]; major 0 never
// existed, so in practice that is [1]. An older client stays connected but is
// listed as outdated.
export const OLDEST_MAJOR = Math.max(1, PROTOCOL_MAJOR - 1);

export function acceptsProtocol(major) {
  return Number.isInteger(major) && major >= OLDEST_MAJOR && major <= PROTOCOL_MAJOR;
}

export const CLOSE = Object.freeze({
  normal: 1000,
  stopping: 1001,
  replaced: 4001,
  unpaired: 4003,
  protocol: 4400,
  heartbeat: 4408,
});

export const LIMITS = Object.freeze({
  frameBytes: 65536,
  windowBytes: 262144,
  highWater: 1048576,
  channels: 256,
  controlBytes: 65536,
  // Requests from the peer that may be in progress at once; more are answered
  // `{ t: "failed", code: "DEVICE_BRIDGE_BUSY" }`.
  requests: 64,
});

export const HEADER_BYTES = 5;
export const MAX_CHANNEL = 0xffffffff;

export const STREAM = Object.freeze({ data: 0, stdout: 0, stderr: 1, stdin: 2 });
export const STREAMS = Object.freeze([0, 1, 2]);

export const CHANNEL_KINDS = Object.freeze(["exec", "spawn", "connect", "upload", "ios"]);

// The streams each end of a channel writes, by kind. Data on any other stream,
// or credit and eof for it, is a protocol error, so a peer cannot park bytes on
// a stream nobody reads. An upload's bytes travel on stdin; its answer is `exit`.
// An `ios` channel (client/ios/ios-channels.js) carries bytes of a simulator on
// stream 0 from the bridge only (a screenshot, a pulled file, logs, crash reports).
export const WRITES = Object.freeze({
  exec: Object.freeze({ opener: [2], acceptor: [0, 1] }),
  spawn: Object.freeze({ opener: [2], acceptor: [0, 1] }),
  connect: Object.freeze({ opener: [0], acceptor: [0] }),
  upload: Object.freeze({ opener: [2], acceptor: [] }),
  ios: Object.freeze({ opener: [], acceptor: [0] }),
});

// How often the link scheduler looks at the socket's buffer while it is above
// LIMITS.highWater (lab-bridge does the same).
export const DRAIN_POLL_MS = 20;

// How long `request` and `open` wait for the peer by default.
export const REQUEST_TIMEOUT_MS = 15000;
