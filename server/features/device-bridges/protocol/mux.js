import { DRAIN_POLL_MS, LIMITS, REQUEST_TIMEOUT_MS } from "./constants.js";
import { Channel } from "./channel.js";
import {
  MESSAGES,
  bridgeError,
  checkControl,
  decodeData,
  encodeControl,
  parseControl,
  protocolError,
} from "./frames.js";

// Channel messages and answers are the mux's own; everything else in MESSAGES is
// an application message that `onMessage` handlers receive.
const OWN = new Set(["open", "opened", "refused", "credit", "eof", "exit", "close"]);
const ANSWERS = new Set(["answer", "failed"]);
// Data frames sent per scheduler turn before yielding to the event loop.
const BURST = 64;

// What crosses the wire from a local error: a stable code and a short detail the
// thrower chose, never the message (it may hold paths).
function refusal(error, fallback) {
  const code =
    typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)
      ? error.code
      : fallback;
  const detail =
    typeof error?.detail === "string" ? error.detail.slice(0, 2000) : undefined;
  return detail ? { code, detail } : { code };
}

/**
 * Channels, requests and credit flow control over one socket.
 *
 * - `send(frame)` puts a string (control) or a Buffer (data) on the socket.
 * - `bufferedAmount()` reports the socket's buffered bytes; data waits while it
 *   is above LIMITS.highWater and is re-checked every DRAIN_POLL_MS.
 * - `onOpen(channel, message)` accepts a channel the peer opened; it may return a
 *   promise. A throw or rejection refuses it with the error's `code`.
 * - `side` is "server" (opens odd channels) or "client" (even, unused in stage 1).
 * - `onError(error)` hears what application code threw where no caller waits: a
 *   notification handler (sync or async) or a stream consumer's `data` handler.
 *   Such an error never escapes `receive`; by default it becomes a process
 *   warning.
 *
 * `receive(frame)` takes text frames as strings and binary frames as bytes; it
 * throws `{ code: "PROTOCOL" }` on a frame that breaks the protocol, and the
 * caller then closes the socket with CLOSE.protocol and the mux with an error.
 */
export class Mux {
  #send;
  #bufferedAmount;
  #onOpen;
  #timers;
  #channels = new Map();
  #opening = new Map();
  #requests = new Map();
  #handlers = new Map();
  #ready = new Set();
  #onError;
  #serving = 0;
  // The one pending scheduler run (an immediate or a drain poll), and whether a
  // run is going on now; together they keep exactly one scheduler loop alive.
  #armed = null;
  #pumping = false;
  #error = null;
  #nextChannel;
  #highestRemote = 0;
  #nextId = 1;
  #link;

  constructor({
    send,
    bufferedAmount = () => 0,
    onOpen,
    side = "server",
    timers = globalThis,
    onError = (error) => process.emitWarning(error),
  }) {
    if (typeof send !== "function") throw new TypeError("send is required");
    this.#send = send;
    this.#bufferedAmount = bufferedAmount;
    this.#onOpen = onOpen;
    this.#timers = timers;
    this.#onError = onError;
    this.side = side;
    this.#nextChannel = side === "client" ? 2 : 1;
    this.#link = {
      control: (message) => this.#control(message),
      error: (error) => this.#report(error),
      ready: (channel) => {
        if (this.#error || channel.done || !channel.sendable()) return;
        this.#ready.add(channel);
        this.#schedule();
      },
      forget: (channel) => {
        this.#channels.delete(channel.id);
        this.#ready.delete(channel);
      },
    };
  }

  /** How many channels are open now (opened by either side). */
  get openChannels() {
    return this.#channels.size;
  }

  get closed() {
    return this.#error !== null;
  }

  /** Opens a channel; rejects with `{ code, detail }` when the peer refuses. */
  open(kind, fields = {}, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    if (this.#error) return Promise.reject(this.#error);
    if (this.#channels.size >= LIMITS.channels)
      return Promise.reject(bridgeError("DEVICE_BRIDGE_CHANNELS_EXHAUSTED"));
    const ch = this.#nextChannel;
    const message = { ...fields, t: "open", ch, kind };
    try {
      checkControl(message);
    } catch (error) {
      return Promise.reject(error);
    }
    this.#nextChannel += 2;
    const channel = new Channel(this.#link, ch, kind, "opener");
    this.#channels.set(ch, channel);
    return new Promise((resolve, reject) => {
      const timer = this.#timers.setTimeout(() => {
        this.#opening.delete(ch);
        channel.close("DEVICE_BRIDGE_TIMEOUT");
        reject(bridgeError("DEVICE_BRIDGE_TIMEOUT"));
      }, timeoutMs);
      this.#opening.set(ch, { resolve, reject, timer, channel });
      this.#control(message);
    });
  }

  /** Sends `message` with a fresh id and resolves the answer's fields. */
  request(message, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    if (this.#error) return Promise.reject(this.#error);
    const id = this.#nextId++;
    let text;
    try {
      text = encodeControl({ ...message, id });
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const timer = this.#timers.setTimeout(() => {
        this.#requests.delete(id);
        reject(bridgeError("DEVICE_BRIDGE_TIMEOUT"));
      }, timeoutMs);
      this.#requests.set(id, { resolve, reject, timer });
      this.#write(text);
    });
  }

  /** Sends a control message that expects no answer. */
  send(message) {
    if (!this.#error) this.#write(encodeControl(message));
  }

  /**
   * One handler per application message type. A message with an `id` is a
   * request: the handler's result (an object) is answered as `{t:"answer"}`, a
   * throw as `{t:"failed", code}`. Returns a function that removes the handler.
   */
  onMessage(type, handler) {
    if (OWN.has(type) || ANSWERS.has(type) || !Object.hasOwn(MESSAGES, type))
      throw new TypeError(`${type} is not an application message`);
    this.#handlers.set(type, handler);
    return () => {
      if (this.#handlers.get(type) === handler) this.#handlers.delete(type);
    };
  }

  receive(frame) {
    if (this.#error) return;
    if (typeof frame === "string") {
      this.#message(parseControl(frame));
      return;
    }
    const { channel, stream, payload } = decodeData(frame);
    const target = this.#channel(channel);
    target?.data(stream, payload);
  }

  /** Ends everything: open requests reject and every channel fails with `error`. */
  close(error = bridgeError("DEVICE_BRIDGE_CLOSED")) {
    if (this.#error) return;
    this.#error = error;
    for (const { reject, timer } of this.#opening.values()) {
      this.#timers.clearTimeout(timer);
      reject(error);
    }
    for (const { reject, timer } of this.#requests.values()) {
      this.#timers.clearTimeout(timer);
      reject(error);
    }
    this.#opening.clear();
    this.#requests.clear();
    for (const channel of [...this.#channels.values()])
      channel.teardown(error, { graceful: false });
    this.#ready.clear();
    if (this.#armed?.poll) this.#timers.clearTimeout(this.#armed.poll);
    this.#armed = null;
  }

  // The channel a frame names, null for one that existed and is gone (late
  // frames are expected), and a protocol error for one that never existed.
  #channel(ch) {
    const channel = this.#channels.get(ch);
    if (channel) return channel;
    const ours = ch % 2 === (this.side === "client" ? 0 : 1);
    if (ours ? ch < this.#nextChannel : ch <= this.#highestRemote) return null;
    throw protocolError(`channel ${ch} was never opened`);
  }

  #message(message) {
    switch (message.t) {
      case "open":
        return this.#accept(message);
      case "opened":
      case "refused":
        return this.#answerOpen(message);
      case "credit":
        return this.#channel(message.ch)?.credit(message.stream, message.bytes);
      case "eof":
        return this.#channel(message.ch)?.eof(message.stream);
      case "exit":
        return this.#channel(message.ch)?.exited(message.code, message.signal);
      case "close": {
        const channel = this.#channel(message.ch);
        if (!channel) return undefined;
        this.#settleOpen(channel.id, (pending) =>
          pending.reject(bridgeError(message.code ?? "DEVICE_BRIDGE_CHANNEL_CLOSED")),
        );
        return channel.teardown(message.code ? bridgeError(message.code) : null, {
          graceful: true,
        });
      }
      case "answer":
      case "failed":
        return this.#answer(message);
      default:
        return this.#deliver(message);
    }
  }

  #accept(message) {
    const { ch } = message;
    const theirs = ch % 2 === (this.side === "client" ? 1 : 0);
    if (!theirs || ch <= this.#highestRemote)
      throw protocolError(`channel ${ch} cannot be opened by the peer`);
    this.#highestRemote = ch;
    if (this.#channels.size >= LIMITS.channels) {
      this.#control({ t: "refused", ch, code: "DEVICE_BRIDGE_CHANNELS_EXHAUSTED" });
      return;
    }
    const channel = new Channel(this.#link, ch, message.kind, "acceptor");
    this.#channels.set(ch, channel);
    new Promise((resolve) => {
      if (!this.#onOpen) throw bridgeError("DEVICE_BRIDGE_UNSUPPORTED");
      resolve(this.#onOpen(channel, message));
    }).then(
      () => {
        if (!channel.done) this.#control({ t: "opened", ch });
      },
      (error) => {
        if (channel.done) return;
        this.#control({ t: "refused", ch, ...refusal(error, "DEVICE_BRIDGE_REFUSED") });
        channel.teardown(null, { graceful: false });
      },
    );
  }

  #settleOpen(ch, settle) {
    const pending = this.#opening.get(ch);
    if (!pending) return null;
    this.#opening.delete(ch);
    this.#timers.clearTimeout(pending.timer);
    settle(pending);
    return pending;
  }

  #answerOpen(message) {
    const channel = this.#channel(message.ch);
    if (!channel) return;
    const pending = this.#settleOpen(message.ch, (entry) => {
      if (message.t === "opened") entry.resolve(entry.channel);
      else entry.reject(bridgeError(message.code, message.detail));
    });
    if (!pending) throw protocolError(`channel ${message.ch} was not being opened`);
    if (message.t === "refused") channel.teardown(null, { graceful: false });
  }

  #answer(message) {
    const pending = this.#requests.get(message.id);
    // A late answer after a timeout is expected and dropped.
    if (!pending) return;
    this.#requests.delete(message.id);
    this.#timers.clearTimeout(pending.timer);
    if (message.t === "failed") {
      pending.reject(bridgeError(message.code, message.detail));
      return;
    }
    const { t: _t, id: _id, ...fields } = message;
    pending.resolve(fields);
  }

  #deliver(message) {
    // Only a function registered with onMessage is ever called: the type comes from
    // the peer, so nothing else it names may be invoked.
    const found = this.#handlers.get(message.t);
    const handler = typeof found === "function" ? found : null;
    if (message.id === undefined) {
      if (!handler) return;
      try {
        Promise.resolve(handler(message)).catch((error) => this.#report(error));
      } catch (error) {
        this.#report(error);
      }
      return;
    }
    const { id } = message;
    if (this.#serving >= LIMITS.requests) {
      this.#control({ t: "failed", id, code: "DEVICE_BRIDGE_BUSY" });
      return;
    }
    this.#serving++;
    new Promise((resolve) => {
      if (!handler) throw bridgeError("DEVICE_BRIDGE_UNHANDLED");
      resolve(handler(message));
    })
      .then(
        (result) => {
          const fields = result && typeof result === "object" ? result : {};
          return encodeControl({ ...fields, t: "answer", id });
        },
        (error) =>
          encodeControl({
            t: "failed",
            id,
            ...refusal(error, "DEVICE_BRIDGE_REQUEST_FAILED"),
          }),
      )
      .catch(() =>
        encodeControl({ t: "failed", id, code: "DEVICE_BRIDGE_ANSWER_INVALID" }),
      )
      .then((text) => {
        this.#serving--;
        if (!this.#error) this.#write(text);
      });
  }

  #report(error) {
    try {
      this.#onError(error);
    } catch {
      // A failing error hook must not turn into a protocol error either.
    }
  }

  #control(message) {
    if (!this.#error) this.#write(encodeControl(message));
  }

  // A socket that refuses a frame is gone: the mux closes with that error rather
  // than throwing into whoever happened to send.
  #write(frame) {
    try {
      this.#send(frame);
    } catch (error) {
      this.close(error);
    }
  }

  // A write callback inside `sendOne` can make another channel ready while a run
  // is going on; that run picks it up, so no second loop is started.
  #schedule() {
    if (this.#armed || this.#pumping || this.#error) return;
    this.#armed = { immediate: this.#timers.setImmediate(() => this.#run()) };
  }

  #run() {
    this.#armed = null;
    this.#pumping = true;
    let next = null;
    try {
      next = this.#pump();
    } finally {
      this.#pumping = false;
    }
    if (next === "drain")
      this.#armed = { poll: this.#timers.setTimeout(() => this.#run(), DRAIN_POLL_MS) };
    else if (next === "yield") this.#schedule();
  }

  #pump() {
    let budget = BURST;
    while (!this.#error && this.#ready.size) {
      if (this.#bufferedAmount() > LIMITS.highWater) return "drain";
      if (budget-- === 0) return "yield";
      const [channel] = this.#ready;
      this.#ready.delete(channel);
      channel.sendOne((frame) => this.#write(frame));
      if (!channel.done && channel.sendable()) this.#ready.add(channel);
    }
    return null;
  }
}
