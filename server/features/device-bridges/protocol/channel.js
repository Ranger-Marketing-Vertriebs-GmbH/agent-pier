import { Duplex } from "node:stream";
import { LIMITS, STREAMS, WRITES } from "./constants.js";
import { bridgeError, encodeData, protocolError } from "./frames.js";

const noop = () => {};
// Payloads below this are copied into a shared buffer per stream, so tiny frames
// cost their bytes and not a Buffer (and a pinned socket chunk) each.
const SMALL_BYTES = 4096;
const COALESCE_BYTES = 16384;

function settled() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  // A channel's `exit` may have no listener (a connect channel never exits); a
  // rejection then must not become an unhandled one.
  promise.catch(noop);
  return { promise, resolve, reject };
}

/**
 * One end of a channel. `stream(n)` is a Duplex: its writable side sends on
 * stream `n` within the peer's credit, its readable side yields what the peer
 * sent on stream `n` and grants credit back only as the consumer reads.
 */
export class Channel {
  #link;
  #streams;
  #exit = settled();
  #closed = settled();
  #cursor = 0;
  #done = false;
  #tearing = false;

  #writes;
  #reads;

  /** `role` is "opener" or "acceptor"; with `kind` it fixes who writes which stream. */
  constructor(link, id, kind, role) {
    this.#link = link;
    this.id = id;
    this.kind = kind;
    this.#writes = WRITES[kind][role];
    this.#reads = WRITES[kind][role === "opener" ? "acceptor" : "opener"];
    this.exit = this.#exit.promise;
    this.closed = this.#closed.promise;
    this.#streams = STREAMS.map((n) => this.#makeStream(n));
  }

  get done() {
    return this.#done;
  }

  stream(n) {
    const state = this.#streams[n];
    if (!state) throw new RangeError(`no stream ${n}`);
    return state.duplex;
  }

  /** Ends this side's writes on stream `n`; the peer sees the end after the data. */
  end(n) {
    const { duplex } = this.#streams[n];
    if (!duplex.writableEnded && !duplex.destroyed) duplex.end();
  }

  /**
   * The accepting side's answer that its process ended: ends the streams this
   * end writes, waits until their bytes are on the wire, then sends `exit`.
   */
  async exitWith({ code = null, signal = null } = {}) {
    await Promise.all(this.#writes.map((n) => this.#finished(n)));
    if (!this.#done) this.#link.control({ t: "exit", ch: this.id, code, signal });
  }

  /** Ends the channel at once; bytes not yet sent are dropped. */
  close(code) {
    if (this.#done) return;
    this.#link.control({ t: "close", ch: this.id, ...(code ? { code } : {}) });
    this.teardown(null, { graceful: false });
  }

  #makeStream(n) {
    const state = {
      n,
      duplex: null,
      // From the peer: bytes waiting for the consumer, and what the peer may
      // still send (it never exceeds the window).
      queue: [],
      tail: null,
      allowance: LIMITS.windowBytes,
      pushed: 0,
      granted: 0,
      wanting: false,
      eof: false,
      ended: false,
      // To the peer: the chunk being sent and the credit left.
      pending: null,
      credit: LIMITS.windowBytes,
    };
    state.duplex = new Duplex({
      // Nothing is read ahead: a byte counts as taken when the consumer asks for
      // the next one, so a paused consumer grants nothing.
      readableHighWaterMark: 0,
      writableHighWaterMark: LIMITS.frameBytes,
      allowHalfOpen: true,
      read: () => this.#pull(state),
      write: (chunk, _encoding, callback) => this.#write(state, chunk, callback),
      final: (callback) => {
        if (!this.#done && this.#writes.includes(n))
          this.#link.control({ t: "eof", ch: this.id, stream: n });
        callback();
      },
      destroy: (error, callback) => {
        state.pending?.callback();
        state.pending = null;
        // A consumer that destroys a stream gives up the channel.
        if (!this.#tearing && !this.#done) this.close();
        callback(error);
      },
    });
    return state;
  }

  #pull(state) {
    const taken = state.pushed - state.duplex.readableLength - state.granted;
    if (taken > 0 && !this.#done && !state.eof) {
      state.granted += taken;
      state.allowance += taken;
      this.#link.control({ t: "credit", ch: this.id, stream: state.n, bytes: taken });
    }
    state.wanting = true;
    this.#deliver(state);
  }

  // In flowing mode `push` runs the consumer's `data` handler right here, inside
  // `receive`. A consumer that throws loses its channel, never the link.
  #deliver(state) {
    try {
      while (state.wanting) {
        if (!state.queue.length) this.#flushTail(state);
        if (!state.queue.length) break;
        const chunk = state.queue.shift();
        state.pushed += chunk.length;
        state.wanting = state.duplex.push(chunk);
      }
      if (state.wanting && !state.queue.length && state.eof && !state.ended) {
        state.ended = true;
        state.duplex.push(null);
      }
    } catch (error) {
      this.#link.error(error);
      this.close("DEVICE_BRIDGE_CONSUMER_FAILED");
    }
  }

  #enqueue(state, payload) {
    if (payload.length < SMALL_BYTES) {
      let { tail } = state;
      if (!tail || tail.used + payload.length > tail.buffer.length) {
        this.#flushTail(state);
        tail = state.tail = { buffer: Buffer.allocUnsafe(COALESCE_BYTES), used: 0 };
      }
      payload.copy(tail.buffer, tail.used);
      tail.used += payload.length;
      return;
    }
    this.#flushTail(state);
    // A view much smaller than its socket chunk would keep the whole chunk alive.
    const pins = payload.byteLength * 2 < payload.buffer.byteLength;
    state.queue.push(pins ? Buffer.from(payload) : payload);
  }

  #flushTail(state) {
    const { tail } = state;
    state.tail = null;
    if (!tail?.used) return;
    const bytes = tail.buffer.subarray(0, tail.used);
    state.queue.push(tail.used * 2 < tail.buffer.length ? Buffer.from(bytes) : bytes);
  }

  #write(state, chunk, callback) {
    if (!this.#writes.includes(state.n))
      return callback(bridgeError("DEVICE_BRIDGE_STREAM_READ_ONLY"));
    if (this.#done) return callback(bridgeError("DEVICE_BRIDGE_CHANNEL_CLOSED"));
    if (!chunk.length) return callback();
    state.pending = { chunk, offset: 0, callback };
    this.#link.ready(this);
  }

  #finished(n) {
    const { duplex } = this.#streams[n];
    if (duplex.writableFinished || duplex.destroyed || this.#done) return undefined;
    return new Promise((resolve) => {
      duplex.once("finish", resolve);
      duplex.once("close", resolve);
      this.closed.then(resolve);
      if (!duplex.writableEnded) duplex.end();
    });
  }

  sendable() {
    return this.#streams.some((state) => state.pending && state.credit > 0);
  }

  /** Puts one data frame from the next stream with data and credit on the wire. */
  sendOne(send) {
    for (let i = 0; i < this.#streams.length; i++) {
      const state = this.#streams[(this.#cursor + i) % this.#streams.length];
      if (!state.pending || state.credit <= 0) continue;
      this.#cursor = (state.n + 1) % this.#streams.length;
      const { chunk, offset } = state.pending;
      const size = Math.min(LIMITS.frameBytes, state.credit, chunk.length - offset);
      state.credit -= size;
      state.pending.offset += size;
      send(encodeData(this.id, state.n, chunk.subarray(offset, offset + size)));
      if (state.pending.offset === chunk.length) {
        const { callback } = state.pending;
        state.pending = null;
        callback();
      }
      return;
    }
  }

  #peerWrites(n, what) {
    if (!this.#reads.includes(n))
      throw protocolError(`${what} on stream ${n} of ${this.kind} channel ${this.id}`);
    return this.#streams[n];
  }

  data(n, payload) {
    const state = this.#peerWrites(n, "data");
    if (state.eof) throw protocolError(`data after eof on channel ${this.id}`);
    if (payload.length > state.allowance)
      throw protocolError(`channel ${this.id} stream ${n} sent beyond its credit`);
    if (!payload.length) return;
    state.allowance -= payload.length;
    this.#enqueue(state, payload);
    this.#deliver(state);
  }

  credit(n, bytes) {
    if (!this.#writes.includes(n))
      throw protocolError(`credit on stream ${n} of ${this.kind} channel ${this.id}`);
    const state = this.#streams[n];
    if (state.credit + bytes > LIMITS.windowBytes)
      throw protocolError(`channel ${this.id} stream ${n} got credit beyond its window`);
    state.credit += bytes;
    if (state.pending) this.#link.ready(this);
  }

  eof(n) {
    const state = this.#peerWrites(n, "eof");
    state.eof = true;
    this.#deliver(state);
  }

  exited(code, signal) {
    this.#exit.resolve({ code, signal });
  }

  /**
   * Ends the channel locally. With `error`, every stream that has an `error`
   * listener errors with it; one without is destroyed quietly, so a stream that
   * was only written to cannot crash the process (`exit` still rejects). A
   * graceful end lets the consumer read what already arrived.
   */
  teardown(error, { graceful }) {
    if (this.#done) return;
    this.#done = true;
    this.#tearing = true;
    this.#link.forget(this);
    for (const state of this.#streams) {
      // After a plain close from the peer a write in progress fails, as later
      // writes do; a local close or failure destroys the stream instead.
      const pending = state.pending;
      state.pending = null;
      if (graceful && !error) {
        pending?.callback(bridgeError("DEVICE_BRIDGE_CHANNEL_CLOSED"));
        state.eof = true;
        this.#deliver(state);
      } else {
        pending?.callback();
        const heard = error && state.duplex.listenerCount("error") > 0;
        state.duplex.destroy(heard ? error : undefined);
      }
    }
    this.#tearing = false;
    this.#exit.reject(error ?? bridgeError("DEVICE_BRIDGE_CHANNEL_CLOSED"));
    this.#closed.resolve();
  }
}
