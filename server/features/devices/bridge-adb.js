import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { deviceError } from "./device-source.js";

/*
 * adb on a phone of a device bridge, shaped like AdbClient (adb-client.js) so the
 * Android code above it runs unchanged: `exec`, `spawnClient` and `connect` over the
 * bridge's link (device-bridges/protocol/mux.js, channel kinds exec, spawn,
 * connect and upload; the bridge's side is client/adb-channels.js).
 *
 * A file on AgentPier's host cannot be named to the bridge: `push <file> <remote>`
 * and `install [-r] <file>` become `blob:<sha256>:<name>`. The bridge is asked
 * `blob.has` first and the bytes cross the link (an upload channel) only when it
 * lacks them; one upload per hash at a time, and at most two at once per bridge.
 *
 * Every channel ends with the call. A link that is gone, or ends during a call,
 * rejects or ends it with DEVICE_UNAVAILABLE and the reason the link gave
 * (DEVICE_BRIDGE_OFFLINE, DEVICE_BRIDGE_UNPAIRED). A phone the bridge no longer
 * sees is DEVICE_UNAVAILABLE with DEVICE_PHONE_DISCONNECTED. Anything else the
 * bridge refuses is DEVICE_ADB_FAILED with the bridge's code as `detail`.
 */
const stderrBytes = 65536;
const UPLOADS = 2;
// A name the bridge accepts (client/adb-channels.js plainName).
const plainName = (name) =>
  Buffer.byteLength(name) <= 255 &&
  !/[/\u0000-\u001f\u007f]/.test(name) &&
  !/^\.\.?$/.test(name);

/** The error a failed channel or request of the link stands for. */
export function linkFailure(error) {
  if (error?.code === "DEVICE_UNAVAILABLE") return error;
  if (error?.code === "DEVICE_PHONE_DISCONNECTED")
    return deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_PHONE_DISCONNECTED" });
  // The link's own wait for an answer (the bridge's DEVICE_BRIDGE_TIMEOUT), or adb's.
  if (typeof error?.code === "string" && error.code.endsWith("_TIMEOUT"))
    return deviceError("DEVICE_ADB_TIMEOUT");
  const detail =
    typeof error?.code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(error.code)
      ? [error.code, error.detail].filter(Boolean).join(": ")
      : undefined;
  return deviceError("DEVICE_ADB_FAILED", detail ? { detail } : {});
}

const sha256File = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

export class BridgeAdb {
  /**
   * `link()` is the bridge's connection (BridgeHub#connection) or null;
   * `offline()` the refusal for a call while there is none.
   */
  constructor({ link, offline }) {
    Object.assign(this, { link, offline });
    // `${mux}:${sha256}` -> the upload under way.
    this.uploads = new Map();
    // Upload channels open now, and the uploads waiting for one: a bridge takes
    // two at once (client/adb-channels.js MAX_UPLOADS).
    this.sending = 0;
    this.queued = [];
  }

  async #slot() {
    if (this.sending < UPLOADS) {
      this.sending++;
      return;
    }
    await new Promise((resolve) => this.queued.push(resolve));
  }

  #free() {
    const next = this.queued.shift();
    if (next) next();
    else this.sending--;
  }

  #mux() {
    const mux = this.link()?.mux;
    if (!mux || mux.closed) throw this.offline();
    return mux;
  }

  // The name a blob keeps on the bridge: the file's own when it is plain.
  #blobArg(sha256, file) {
    const name = path.basename(file);
    return name && plainName(name) ? `blob:${sha256}:${name}` : `blob:${sha256}`;
  }

  /**
   * Makes sure the bridge on `mux` has the bytes of host file `file` (a blob) and
   * resolves their hash; a simulator's install and push name it as `blob`
   * (simulator-source.js).
   */
  async upload(mux, file) {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw deviceError("DEVICE_ADB_FAILED", { detail: "not a file" });
    const sha256 = await sha256File(file);
    const key = sha256;
    let pending = this.uploads.get(key);
    if (!pending || pending.mux !== mux) {
      const work = (async () => {
        const { has } = await mux.request({ t: "blob.has", sha256 });
        if (has === true) return;
        await this.#slot();
        try {
          const channel = await mux.open("upload", { sha256, size: stat.size });
          const input = channel.stream(2);
          input.on("error", () => {});
          fs.createReadStream(file).pipe(input);
          await channel.exit;
          channel.close();
        } finally {
          this.#free();
        }
      })();
      pending = { mux, work };
      this.uploads.set(key, pending);
      work.then(
        () => this.uploads.get(key) === pending && this.uploads.delete(key),
        () => this.uploads.get(key) === pending && this.uploads.delete(key),
      );
    }
    await pending.work;
    return sha256;
  }

  // A host path in `args` (push, install) as the blob the bridge holds.
  async #rewrite(mux, args) {
    const [verb] = args;
    const at =
      verb === "push" && args.length === 3
        ? 1
        : verb === "install" && args.length >= 2
          ? args.length - 1
          : -1;
    if (at < 0) return args;
    const file = args[at];
    const sha256 = await this.upload(mux, file);
    return args.map((arg, index) => (index === at ? this.#blobArg(sha256, file) : arg));
  }

  /**
   * `adb -s <serial> <args>` on the phone, as AdbClient#exec: resolves `{ stdout,
   * stderr, code, truncated }`; `timeoutMs`, `maxBytes`, `input`, `signal`,
   * `encoding` and `onData` as there.
   */
  async exec(
    serial,
    args,
    {
      timeoutMs = 30000,
      maxBytes = 1048576,
      input,
      signal,
      encoding = "utf8",
      onData,
    } = {},
  ) {
    if (signal?.aborted) throw deviceError("DEVICE_ADB_CANCELLED");
    const mux = this.#mux();
    let channel = null;
    let reason = null;
    let halt;
    // Ends the wait for an upload or an open that never comes.
    const halted = new Promise((_, reject) => (halt = reject));
    halted.catch(() => {});
    const stop = (why) => {
      reason ??= why;
      if (why) halt(deviceError(why));
      channel?.close();
    };
    const timer = setTimeout(() => stop("DEVICE_ADB_TIMEOUT"), timeoutMs);
    const abort = () => stop("DEVICE_ADB_CANCELLED");
    signal?.addEventListener("abort", abort, { once: true });
    try {
      let sent;
      try {
        sent = await Promise.race([this.#rewrite(mux, args), halted]);
        const opening = mux.open(
          "exec",
          { serial, args: sent, ...(input !== undefined && { stdin: true }) },
          { timeoutMs },
        );
        // A channel that opens after the call ended is closed at once.
        opening.then(
          (late) => reason && late.close(),
          () => {},
        );
        channel = await Promise.race([opening, halted]);
      } catch (error) {
        if (reason) throw deviceError(reason);
        throw linkFailure(error);
      }
      if (reason) {
        channel.close();
        throw deviceError(reason);
      }
      const stdin = channel.stream(2);
      stdin.on("error", () => {});
      if (input !== undefined) stdin.end(input);
      else stdin.end();
      const chunks = [];
      let size = 0;
      let truncated = false;
      let errors = "";
      const out = channel.stream(0);
      const err = channel.stream(1);
      out.on("error", () => {});
      err.on("error", () => {});
      out.on("data", (chunk) => {
        if (truncated) return;
        const room = maxBytes - size;
        if (chunk.length > room) {
          truncated = true;
          chunk = chunk.subarray(0, room);
          stop(null);
        }
        size += chunk.length;
        if (!onData) return chunks.push(Buffer.from(chunk));
        try {
          onData(Buffer.from(chunk));
        } catch {
          stop("DEVICE_ADB_FAILED");
        }
      });
      err.setEncoding("utf8");
      err.on("data", (text) => {
        if (errors.length < stderrBytes) errors = (errors + text).slice(0, stderrBytes);
      });
      const ended = (stream) =>
        new Promise((resolve) => {
          if (stream.readableEnded || stream.destroyed) return resolve();
          stream.once("end", resolve);
          stream.once("close", resolve);
        });
      let code = null;
      try {
        ({ code } = await channel.exit);
        await Promise.all([ended(out), ended(err)]);
      } catch (error) {
        if (reason) throw deviceError(reason);
        if (!truncated) throw linkFailure(error);
      } finally {
        channel.close();
      }
      if (reason) throw deviceError(reason);
      const stdout = Buffer.concat(chunks);
      return {
        stdout: encoding === "buffer" ? stdout : stdout.toString(encoding),
        stderr: errors,
        code: truncated ? null : code,
        truncated,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  /**
   * `adb -s <serial> <args>` as a child that runs until it is ended
   * (AdbClient#spawnClient): an EventEmitter with `stdout`, `stderr` and
   * `kill(signal)`, emitting `close(code, signal)` once, and `error` only to a
   * listener. A link that ends closes it with `(null, null)`.
   */
  async spawnClient(serial, args) {
    const mux = this.#mux();
    let channel;
    try {
      channel = await mux.open("spawn", { serial, args });
    } catch (error) {
      throw linkFailure(error);
    }
    channel.stream(2).on("error", () => {});
    channel.end(2);
    const child = new EventEmitter();
    child.stdout = channel.stream(0);
    child.stderr = channel.stream(1);
    child.exitCode = null;
    child.signalCode = null;
    let closed = false;
    const close = (code, signal) => {
      if (closed) return;
      closed = true;
      child.exitCode = code;
      child.signalCode = signal;
      channel.close();
      child.emit("close", code, signal);
    };
    child.kill = (signal = "SIGTERM") => {
      if (closed) return false;
      close(null, signal);
      return true;
    };
    channel.exit.then(
      async ({ code, signal }) => {
        await new Promise((resolve) => setImmediate(resolve));
        close(code, signal);
      },
      (error) => {
        if (!closed && child.listenerCount("error"))
          child.emit("error", linkFailure(error));
        close(null, null);
      },
    );
    return child;
  }

  /**
   * A stream to `service` on the phone (AdbClient#connect): a Duplex shaped like a
   * socket that is destroyed (and emits `close`) once the phone's end ended.
   */
  async connect(serial, service, { timeoutMs = 5000 } = {}) {
    const mux = this.#mux();
    let channel;
    try {
      channel = await mux.open("connect", { serial, service }, { timeoutMs });
    } catch (error) {
      throw linkFailure(error);
    }
    const socket = channel.stream(0);
    socket.setNoDelay = () => socket;
    socket.setTimeout = () => socket;
    socket.once("end", () => socket.destroy());
    return socket;
  }
}
