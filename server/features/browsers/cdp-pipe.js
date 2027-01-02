import { EventEmitter } from "node:events";

// Chrome DevTools Protocol over `--remote-debugging-pipe`: JSON messages, each
// terminated by a NUL byte, written to the browser's fd 3 and read from its fd 4. No
// TCP port is ever opened for the browser.

const failure = (code, message, extra) =>
  Object.assign(new Error(message), { code }, extra);

export class CdpPipe extends EventEmitter {
  /** `input`: writable (the browser's fd 3); `output`: readable (its fd 4). */
  constructor({ input, output, timeoutMs = 5000 }) {
    super();
    // Every consumer (guard, window keeper, input, tools) taps the same pipe.
    this.setMaxListeners(0);
    Object.assign(this, { input, output, timeoutMs });
    this.id = 0;
    this.pending = new Map();
    this.buffer = "";
    this.closed = false;
    output.setEncoding?.("utf8");
    output.on("data", (chunk) => this.receive(chunk));
    output.on("end", () => this.end());
    output.on("close", () => this.end());
    output.on("error", () => this.end());
    input.on("error", () => this.end());
    input.on("close", () => this.end());
  }

  /**
   * One CDP call; resolves with its result. It waits `timeoutMs` for the answer (the
   * pipe's own wait when not told), then fails with BROWSER_CDP_TIMEOUT.
   */
  send(method, params = {}, sessionId, { timeoutMs = this.timeoutMs } = {}) {
    if (this.closed) return Promise.reject(failure("BROWSER_CLOSED", "Browser closed"));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(failure("BROWSER_CDP_TIMEOUT", `${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const message = { id, method, params, ...(sessionId && { sessionId }) };
      try {
        this.input.write(`${JSON.stringify(message)}\0`);
      } catch {
        this.end();
      }
    });
  }

  /** The calls and events of one attached target session. */
  session(sessionId) {
    const listeners = new Map();
    return {
      send: (method, params) => this.send(method, params, sessionId),
      on: (event, fn) => {
        const wrapped = (name, params, from) => {
          if (name === event && from === sessionId) fn(params);
        };
        listeners.set(fn, wrapped);
        this.on("event", wrapped);
      },
      off: (event, fn) => {
        const wrapped = listeners.get(fn);
        if (!wrapped) return;
        listeners.delete(fn);
        this.off("event", wrapped);
      },
    };
  }

  receive(chunk) {
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf("\0")) >= 0) {
      const frame = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      if (frame) this.message(frame);
    }
  }

  message(frame) {
    let message;
    try {
      message = JSON.parse(frame);
    } catch {
      return;
    }
    // Taps (socketLike) see every frame in wire order, before the promises settle.
    this.emit("message", message);
    if (message.id !== undefined) {
      const waiting = this.pending.get(message.id);
      if (!waiting) return;
      this.pending.delete(message.id);
      clearTimeout(waiting.timer);
      if (message.error)
        waiting.reject(
          failure("BROWSER_CDP_FAILED", message.error.message || "CDP error", {
            cdp: { code: message.error.code, message: message.error.message },
          }),
        );
      else waiting.resolve(message.result ?? {});
    } else if (message.method) {
      this.emit("event", message.method, message.params ?? {}, message.sessionId);
    }
  }

  end() {
    if (this.closed) return;
    this.closed = true;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(failure("BROWSER_CLOSED", "Browser closed"));
    }
    this.pending.clear();
    this.emit("close");
  }

  close() {
    this.end();
    this.input.destroy?.();
    this.output.destroy?.();
  }
}

/**
 * One browser-level WebSocket emulated over the pipe, for code written against a
 * WebSocket (NavigationGuard, CdpInput, BrowserWindowKeeper). Outgoing ids are
 * remapped to the pipe's own, so they cannot clash with the pipe's other calls, and
 * the answer carries the caller's id again.
 */
export function socketLike(pipe) {
  const listeners = { message: new Set(), close: new Set(), open: new Set() };
  const socket = {
    readyState: pipe.closed ? 3 : 1,
    onopen: null,
    onmessage: null,
    onclose: null,
    onerror: null,
    addEventListener(type, fn) {
      listeners[type]?.add(fn);
      if (type === "open") queueMicrotask(() => fire("open", {}));
    },
    removeEventListener(type, fn) {
      listeners[type]?.delete(fn);
    },
    send(json) {
      if (socket.readyState !== 1) return;
      const { id, method, params, sessionId } = JSON.parse(json);
      // A closed pipe takes no id: the socket closes instead of reusing the last one.
      if (pipe.closed) return onClose();
      // Mapped before the call goes out: an answer can arrive within the write.
      const mine = pipe.id + 1;
      mapped.set(mine, { id, sessionId });
      const call = pipe.send(method, params, sessionId);
      // Only a call the browser never answered ends here; answers arrive in `onFrame`.
      call.catch((error) => {
        if (!mapped.delete(mine)) return;
        deliver({
          id,
          error: { code: -32000, message: error.message },
          ...(sessionId && { sessionId }),
        });
      });
    },
    close() {
      if (socket.readyState === 3) return;
      socket.readyState = 3;
      pipe.off("message", onFrame);
      pipe.off("close", onClose);
      fire("close", {});
    },
  };
  const fire = (type, event) => {
    socket[`on${type}`]?.(event);
    for (const fn of [...listeners[type]]) fn(event);
  };
  const deliver = (message) => {
    if (socket.readyState === 1) fire("message", { data: JSON.stringify(message) });
  };
  const mapped = new Map();
  const onFrame = (message) => {
    if (message.id === undefined) {
      if (message.method) deliver(message);
      return;
    }
    const own = mapped.get(message.id);
    if (!own) return;
    mapped.delete(message.id);
    deliver({ ...message, id: own.id });
  };
  const onClose = () => {
    if (socket.readyState === 3) return;
    socket.readyState = 3;
    fire("close", {});
  };
  pipe.on("message", onFrame);
  pipe.on("close", onClose);
  // A consumer that sets `onopen` as on a WebSocket is told once it is set.
  let opener = null;
  Object.defineProperty(socket, "onopen", {
    get: () => opener,
    set(fn) {
      opener = fn;
      if (fn) queueMicrotask(() => fn({}));
    },
  });
  return socket;
}
