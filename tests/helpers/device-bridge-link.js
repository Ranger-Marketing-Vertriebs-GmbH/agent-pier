// Two device bridge muxes joined by an in-memory socket. Each direction delivers
// one frame per macrotask, like a network, and reports the bytes it still holds
// as `bufferedAmount`, so the scheduler's high-water mark takes part.
//
// The wire is tapped: `ledger` follows every sender's credit per (direction,
// channel, stream) exactly as the protocol defines it (start with the window,
// minus data sent, plus credit the sender received) and records a violation the
// moment it would drop below zero or rise above the window.
import { Mux } from "../../server/features/device-bridges/protocol/mux.js";
import {
  decodeData,
  parseControl,
} from "../../server/features/device-bridges/protocol/frames.js";
import { LIMITS } from "../../server/features/device-bridges/protocol/constants.js";

function direction(from, to, ledger) {
  const queue = [];
  let buffered = 0;
  let scheduled = false;
  let target = null;
  const sizeOf = (frame) =>
    typeof frame === "string" ? Buffer.byteLength(frame) : frame.length;
  const flush = () => {
    scheduled = false;
    const frame = queue.shift();
    if (frame === undefined) return;
    buffered -= sizeOf(frame);
    ledger.delivered(to, frame);
    target.receive(frame);
    if (queue.length) arm();
  };
  const arm = () => {
    if (scheduled) return;
    scheduled = true;
    setImmediate(flush);
  };
  return {
    connect(mux) {
      target = mux;
    },
    send(frame) {
      ledger.sent(from, frame);
      queue.push(frame);
      buffered += sizeOf(frame);
      arm();
    },
    bufferedAmount: () => buffered,
  };
}

export function creditLedger() {
  const credit = new Map();
  const violations = [];
  const dataBytes = new Map();
  const messages = [];
  const key = (from, ch, stream) => `${from}:${ch}:${stream}`;
  const get = (k) => credit.get(k) ?? LIMITS.windowBytes;
  const set = (k, value) => {
    if (value < 0 || value > LIMITS.windowBytes) violations.push(`${k} credit ${value}`);
    credit.set(k, value);
  };
  return {
    violations,
    /** Every control message on the wire, with the side that sent it. */
    messages,
    get credits() {
      return messages.filter((message) => message.t === "credit");
    },
    /** Data bytes `from` put on the wire for channel `ch`, stream `stream`. */
    sentBytes: (from, ch, stream = 0) => dataBytes.get(key(from, ch, stream)) ?? 0,
    sent(from, frame) {
      if (typeof frame === "string") {
        const message = parseControl(frame);
        messages.push({ from, ...message });
        return;
      }
      const { channel, stream, payload } = decodeData(frame);
      const k = key(from, channel, stream);
      set(k, get(k) - payload.length);
      dataBytes.set(k, (dataBytes.get(k) ?? 0) + payload.length);
    },
    delivered(to, frame) {
      if (typeof frame !== "string") return;
      const message = parseControl(frame);
      if (message.t !== "credit") return;
      // A credit delivered to `to` lets `to` send more on that channel and stream.
      const k = key(to, message.ch, message.stream);
      set(k, get(k) + message.bytes);
    },
  };
}

/**
 * `server` opens channels; `client` accepts them through `onOpen`. Names in the
 * ledger are the sending side ("server" or "client").
 */
export function muxPair({
  onOpen,
  server: serverOptions = {},
  client: clientOptions = {},
} = {}) {
  const ledger = creditLedger();
  const toClient = direction("server", "client", ledger);
  const toServer = direction("client", "server", ledger);
  const server = new Mux({
    side: "server",
    send: toClient.send,
    bufferedAmount: toClient.bufferedAmount,
    ...serverOptions,
  });
  const client = new Mux({
    side: "client",
    send: toServer.send,
    bufferedAmount: toServer.bufferedAmount,
    onOpen,
    ...clientOptions,
  });
  toClient.connect(client);
  toServer.connect(server);
  return { server, client, ledger };
}

/** Deterministic bytes so order and completeness can be compared. */
export function pattern(seed, size) {
  const bytes = Buffer.allocUnsafe(size);
  let state = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    bytes[i] = state & 0xff;
  }
  return bytes;
}

export const ticks = async (count = 1) => {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Collects a readable until it ends. */
export function collect(readable) {
  const chunks = [];
  readable.on("data", (chunk) => chunks.push(chunk));
  return new Promise((resolve, reject) => {
    readable.once("end", () => resolve(Buffer.concat(chunks)));
    readable.once("error", reject);
  });
}
