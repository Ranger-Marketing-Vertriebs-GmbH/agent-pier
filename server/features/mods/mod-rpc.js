// Line-delimited JSON-RPC 2.0 peer. Node built-ins only: this module is also the
// basis of the client library that runs inside the mod process. The other side is
// untrusted, so nothing a peer sends may throw out of `feed`.
import { StringDecoder } from "node:string_decoder";

const MAX_LINE_LENGTH = 1024 * 1024;
const GARBAGE_PREVIEW = 1024;
const SERVER_ERROR = -32000;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stopped(reason) {
  const detail = reason?.message ? `: ${reason.message}` : "";
  return Object.assign(new Error(`The mod connection is closed${detail}`), {
    code: "MOD_STOPPED",
  });
}

function toRpcError(error) {
  const message = typeof error?.message === "string" ? error.message : String(error);
  const data = {};
  if (typeof error?.code === "string") data.code = error.code;
  if (Number.isInteger(error?.status)) data.status = error.status;
  return { code: SERVER_ERROR, message, data };
}

function fromRpcError(payload) {
  if (!isObject(payload)) {
    return Object.assign(new Error("The mod returned an error"), { code: "MOD_ERROR" });
  }
  const data = isObject(payload.data) ? payload.data : {};
  const error = new Error(
    typeof payload.message === "string" ? payload.message : "The mod returned an error",
  );
  error.code = typeof data.code === "string" ? data.code : "MOD_ERROR";
  if (Number.isInteger(data.status)) error.status = data.status;
  return error;
}

export function createRpcPeer({
  write,
  onRequest,
  onNotification,
  onGarbage,
  timers = globalThis,
}) {
  const decoder = new StringDecoder("utf8");
  const pending = new Map();
  let parts = [];
  let partsLength = 0;
  let discarding = false;
  let nextId = 1;
  let closed = false;

  const garbage = (line) => {
    try {
      onGarbage?.(line);
    } catch {
      // A failing observer must not break framing.
    }
  };

  const resetBuffer = () => {
    parts = [];
    partsLength = 0;
  };

  const send = (message) => write(`${JSON.stringify(message)}\n`);

  function settle(id) {
    const entry = pending.get(id);
    if (!entry) return null;
    pending.delete(id);
    timers.clearTimeout(entry.timer);
    return entry;
  }

  async function answer(message) {
    const { id, method, params } = message;
    let reply;
    try {
      reply = { jsonrpc: "2.0", id, result: (await onRequest(method, params)) ?? null };
    } catch (error) {
      reply = { jsonrpc: "2.0", id, error: toRpcError(error) };
    }
    if (closed) return;
    try {
      send(reply);
    } catch {
      // The pipe is gone; the owner of the peer notices through its own channel.
    }
  }

  function handle(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      garbage(line);
      return;
    }
    if (!isObject(message) || message.jsonrpc !== "2.0") {
      garbage(line);
      return;
    }
    const hasId = typeof message.id === "number" || typeof message.id === "string";
    if (typeof message.method === "string") {
      if (hasId) {
        void answer(message);
      } else if (message.id === undefined) {
        try {
          onNotification?.(message.method, message.params);
        } catch {
          // Notification handlers are fire and forget.
        }
      } else {
        garbage(line);
      }
      return;
    }
    if (hasId && ("result" in message || "error" in message)) {
      const entry = settle(message.id);
      if (!entry) return; // unknown or timed-out id: drop silently
      if ("error" in message) entry.reject(fromRpcError(message.error));
      else entry.resolve(message.result);
      return;
    }
    if (message.id === null && "error" in message) return; // peer could not parse us
    garbage(line);
  }

  function feed(chunk) {
    if (closed) return;
    // Search only the newly arrived text and join the parts when a line ends, so the
    // cost stays linear in the bytes received even for many tiny chunks.
    let rest = typeof chunk === "string" ? chunk : decoder.write(chunk);
    for (;;) {
      const newline = rest.indexOf("\n");
      if (newline === -1) break;
      const head = rest.slice(0, newline);
      rest = rest.slice(newline + 1);
      if (discarding) {
        discarding = false; // the oversized line is finished and was reported
        resetBuffer();
      } else {
        const line = (parts.length ? parts.join("") + head : head).replace(/\r$/, "");
        resetBuffer();
        if (line.length > MAX_LINE_LENGTH) garbage(line.slice(0, GARBAGE_PREVIEW));
        else if (line.trim()) handle(line);
      }
      if (closed) return;
    }
    if (discarding || !rest) return;
    parts.push(rest);
    partsLength += rest.length;
    if (partsLength > MAX_LINE_LENGTH) {
      garbage(parts.join("").slice(0, GARBAGE_PREVIEW));
      resetBuffer();
      discarding = true;
    }
  }

  function request(method, params, timeoutMs) {
    if (closed) return Promise.reject(stopped());
    return new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = timers.setTimeout(() => {
        if (!settle(id)) return;
        reject(
          Object.assign(new Error(`The mod did not answer ${method} in time`), {
            code: "MOD_TIMEOUT",
          }),
        );
      }, timeoutMs);
      timer?.unref?.();
      pending.set(id, { resolve, reject, timer });
      try {
        send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        settle(id);
        reject(error);
      }
    });
  }

  function notify(method, params) {
    if (closed) return;
    try {
      send({ jsonrpc: "2.0", method, params });
    } catch {
      // Notifications are best effort.
    }
  }

  function close(reason) {
    if (closed) return;
    closed = true;
    resetBuffer();
    for (const id of [...pending.keys()]) settle(id)?.reject(stopped(reason));
  }

  return { feed, request, notify, close };
}
