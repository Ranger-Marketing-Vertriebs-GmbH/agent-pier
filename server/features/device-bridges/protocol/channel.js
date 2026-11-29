import { Duplex } from "node:stream";
import { LIMITS, STREAMS } from "./constants.js";
import { bridgeError, encodeData, protocolError } from "./frames.js";

const noop = () => {};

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

  constructor(link, id, kind) {
    this.#link = link;
    this.id = id;
    this.kind = kind;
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
   * The accepting side's answer that its process ended: ends streams 0 and 1,
   * waits until their bytes are on the wire, then sends `exit`.
   */
  async exitWith({ code = null, signal = null } = {}) {
    await Promise.all([0, 1].map((n) => this.#finished(n)));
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
        if (!this.#done) this.#link.control({ t: "eof", ch: this.id, stream: n });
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

  #deliver(state) {
    while (state.wanting && state.queue.length) {
      const chunk = state.queue.shift();
      state.pushed += chunk.length;
      state.wanting = state.duplex.push(chunk);
    }
    if (state.wanting && !state.queue.length && state.eof && !state.ended) {
      state.ended = true;
      state.duplex.push(null);
    }
  }

  #write(state, chunk, callback) {
    if (this.#done || !chunk.length) return callback();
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

  data(n, payload) {
    const state = this.#streams[n];
    if (state.eof) throw protocolError(`data after eof on channel ${this.id}`);
    if (payload.length > state.allowance)
      throw protocolError(`channel ${this.id} stream ${n} sent beyond its credit`);
    if (!payload.length) return;
    state.allowance -= payload.length;
    state.queue.push(payload);
    this.#deliver(state);
  }

  credit(n, bytes) {
    const state = this.#streams[n];
    if (state.credit + bytes > LIMITS.windowBytes)
      throw protocolError(`channel ${this.id} stream ${n} got credit beyond its window`);
    state.credit += bytes;
    if (state.pending) this.#link.ready(this);
  }

  eof(n) {
    const state = this.#streams[n];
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
      state.pending?.callback();
      state.pending = null;
      if (graceful && !error) {
        state.eof = true;
        this.#deliver(state);
      } else {
        const heard = error && state.duplex.listenerCount("error") > 0;
        state.duplex.destroy(heard ? error : undefined);
      }
    }
    this.#tearing = false;
    this.#exit.reject(error ?? bridgeError("DEVICE_BRIDGE_CHANNEL_CLOSED"));
    this.#closed.resolve();
  }
}
