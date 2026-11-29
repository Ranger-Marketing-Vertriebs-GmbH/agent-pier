import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../protocol/frames.js";
import { BLOB_MAX_BYTES } from "./blob-cache.js";

/*
 * The channels AgentPier opens to reach the phones of a device bridge
 * (protocol/constants.js names the kinds and who writes which stream):
 *
 * - `exec { serial, args, stdin? }`: `adb -s <serial> <args>`; AgentPier's stdin
 *   (stream 2, only with `stdin: true`), the command's stdout and stderr (streams 0
 *   and 1), then `exit { code, signal }`. A channel AgentPier closes kills it.
 * - `spawn`: the same for a command that runs until AgentPier closes the channel
 *   (the helper on a phone): SIGTERM, SIGKILL after a second.
 * - `connect { serial, service }`: a stream to `localabstract:<name>` on the phone
 *   through the bridge's adb server (host:transport, then the service), piped on
 *   stream 0 both ways.
 * - `upload { sha256, size }`: the bytes of a file on stream 2 into the blob cache
 *   (blob-cache.js), answered `exit { code: 0 }` once they match.
 *   At most two run at once (DEVICE_BRIDGE_BUSY), and never more bytes at once
 *   than the cache holds (DEVICE_BRIDGE_BLOB_TOO_LARGE). A blob that cannot be kept
 *   closes the channel with its code (DEVICE_BRIDGE_BLOB_INVALID, _DISK_FULL,
 *   _BLOB_WRITE_FAILED), which AgentPier names, and is logged with its cause.
 * - The request `blob.has { sha256 }` answers `{ has }`.
 *
 * What a command may be (`checkArgs`), so AgentPier cannot make the bridge read or
 * change the computer it runs on: `shell …` and `exec-out …` (run on the phone),
 * `push blob:<sha256>[:<name>] <device path>` and `install [-r] blob:<sha256>[:<name>]`.
 * Anything else, `pull`, `forward`, `reverse`, `root`, `disable-verity`, `emu` and
 * a push of a path on this computer included, is refused with
 * DEVICE_BRIDGE_VERB_REFUSED. A blob is handed to adb as a link named `<name>` in a
 * private folder of its own (adb installs only a name ending in `.apk`, and a push
 * onto a folder keeps the name), and that folder's path is taken out of what the
 * command says. The serial must be one the bridge's adb lists as ready
 * (DEVICE_PHONE_DISCONNECTED otherwise).
 */
const BLOB = /^blob:([0-9a-f]{64})(?::(.+))?$/s;
// A file name of its own: no folder, no control character, not `.` or `..`.
export const plainName = (name) =>
  typeof name === "string" &&
  Buffer.byteLength(name) <= 255 &&
  !/[/\u0000-\u001f\u007f]/.test(name) &&
  !/^\.\.?$/.test(name);
const MAX_ARGS = 64;
const MAX_ARG_BYTES = 32_768;
const KILL_MS = 1000;
// Uploads at once per bridge; AgentPier sends at most this many (bridge-adb.js).
export const MAX_UPLOADS = 2;
const BUFFERED_BYTES = 1 << 20;

const refused = () => bridgeError("DEVICE_BRIDGE_VERB_REFUSED");

/**
 * Checks the adb arguments of an exec or spawn channel. Returns `{ args, blob }`
 * with `blob: { sha256, name, at }` (`at`: its index in `args`) for push and
 * install. Throws DEVICE_BRIDGE_VERB_REFUSED.
 */
export function checkArgs(args) {
  if (
    !Array.isArray(args) ||
    !args.length ||
    args.length > MAX_ARGS ||
    !args.every(
      (arg) =>
        typeof arg === "string" &&
        !arg.includes("\0") &&
        Buffer.byteLength(arg) <= MAX_ARG_BYTES,
    )
  )
    throw refused();
  const [verb, ...rest] = args;
  if (verb === "shell" || verb === "exec-out") {
    if (!rest.length) throw refused();
    return { args, blob: null };
  }
  const blobAt = (at) => {
    const match = BLOB.exec(args[at] ?? "");
    if (!match) throw refused();
    if (match[2] !== undefined && !plainName(match[2])) throw refused();
    const name = match[2] ?? match[1];
    return { sha256: match[1], name, at };
  };
  if (verb === "push" && args.length === 3) {
    const remote = args[2];
    if (!remote.startsWith("/") || /[\u0000-\u001f]/.test(remote)) throw refused();
    return { args, blob: blobAt(1) };
  }
  if (verb === "install" && args.length === 2) return { args, blob: blobAt(1) };
  if (verb === "install" && args.length === 3 && args[1] === "-r")
    return { args, blob: blobAt(2) };
  throw refused();
}

// Writes to a channel that closed meanwhile fail; nothing more is to be done then.
const quiet = (stream) => stream.on("error", () => {});

export function adbChannels({
  adb,
  env,
  server,
  cache,
  tracker,
  spawn = nodeSpawn,
  log = () => {},
}) {
  const temp = path.join(cache.dir, "..", "run");
  // Staging folders an earlier run left (it ended during a command).
  fs.rmSync(temp, { recursive: true, force: true });
  // Uploads under way, and the bytes they announced.
  let uploads = 0;
  let inFlight = 0;
  const ready = (serial) => {
    if (typeof serial !== "string" || tracker.stateOf(serial) !== "device")
      throw bridgeError("DEVICE_PHONE_DISCONNECTED");
  };

  // The blob as a file named as the caller's, in a folder of its own.
  function stage(blob) {
    if (!cache.has(blob.sha256)) throw bridgeError("DEVICE_BRIDGE_BLOB_MISSING");
    fs.mkdirSync(temp, { recursive: true, mode: 0o700 });
    const folder = path.join(temp, randomBytes(8).toString("hex"));
    fs.mkdirSync(folder, { mode: 0o700 });
    const file = path.join(folder, blob.name);
    try {
      fs.linkSync(cache.path(blob.sha256), file);
    } catch {
      fs.copyFileSync(cache.path(blob.sha256), file);
    }
    return { folder, file };
  }

  function run(channel, message) {
    ready(message.serial);
    const { args, blob } = checkArgs(message.args);
    const staged = blob ? stage(blob) : null;
    const argv = staged
      ? args.map((arg, at) => (at === blob.at ? staged.file : arg))
      : args;
    const child = spawn(adb, ["-s", message.serial, ...argv], {
      env,
      cwd: env.HOME,
      stdio: [message.stdin === true ? "pipe" : "ignore", "pipe", "pipe"],
    });
    const out = channel.stream(0);
    const err = channel.stream(1);
    quiet(out);
    quiet(err);
    const cleanup = () =>
      staged && fs.rmSync(staged.folder, { recursive: true, force: true });
    if (staged) {
      // Short answers: the staging folder is taken out of what adb says.
      const scrub = (text) => text.split(`${staged.folder}/`).join("");
      const collect = (from, to) => {
        let text = "";
        from.setEncoding("utf8");
        from.on("data", (chunk) => {
          if (text.length < BUFFERED_BYTES) text += chunk;
        });
        from.on("end", () => to.end(scrub(text)));
      };
      collect(child.stdout, out);
      collect(child.stderr, err);
    } else {
      child.stdout.pipe(out);
      child.stderr.pipe(err);
    }
    if (message.stdin === true) {
      child.stdin.on("error", () => {});
      channel.stream(2).pipe(child.stdin);
    }
    let exited = false;
    channel.closed.then(() => {
      if (exited) return;
      if (channel.kind === "exec") child.kill("SIGKILL");
      else {
        child.kill("SIGTERM");
        setTimeout(() => !exited && child.kill("SIGKILL"), KILL_MS).unref();
      }
    });
    return new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", (error) => {
        exited = true;
        cleanup();
        log(`adb did not start (${error?.code || "error"}).`);
        reject(bridgeError("DEVICE_ADB_FAILED"));
      });
      child.once("close", (code, signal) => {
        exited = true;
        cleanup();
        channel.exitWith({ code, signal }).catch(() => {});
      });
    });
  }

  async function connect(channel, message) {
    ready(message.serial);
    if (
      typeof message.service !== "string" ||
      !/^localabstract:[\w.-]{1,100}$/.test(message.service)
    )
      throw bridgeError("DEVICE_BRIDGE_VERB_REFUSED");
    const socket = await server.open(
      [`host:transport:${message.serial}`, message.service],
      {
        timeoutMs: 5000,
      },
    );
    const stream = channel.stream(0);
    quiet(stream);
    socket.on("error", () => {});
    socket.pipe(stream);
    stream.pipe(socket);
    // The phone's end closed: what it sent goes out first, then the channel ends.
    socket.once("close", (failed) => {
      if (failed || stream.writableFinished || stream.destroyed) channel.close();
      else stream.once("finish", () => channel.close());
    });
    channel.closed.then(() => socket.destroy());
    socket.resume();
  }

  function upload(channel, message) {
    const { sha256, size } = message;
    if (
      typeof sha256 !== "string" ||
      !Number.isSafeInteger(size) ||
      size > BLOB_MAX_BYTES
    )
      throw bridgeError("DEVICE_BRIDGE_BLOB_INVALID");
    if (uploads >= MAX_UPLOADS) throw bridgeError("DEVICE_BRIDGE_BUSY");
    if (inFlight + size > cache.capBytes)
      throw bridgeError("DEVICE_BRIDGE_BLOB_TOO_LARGE");
    uploads++;
    inFlight += size;
    const input = channel.stream(2);
    quiet(input);
    cache
      .write(sha256, size, input)
      .then(
        () => channel.exitWith({ code: 0 }).catch(() => {}),
        (error) => {
          // The channel's own end (the link went) is no failure of the cache.
          if (channel.done) return;
          const code = error?.code?.startsWith?.("DEVICE_BRIDGE_")
            ? error.code
            : "DEVICE_BRIDGE_BLOB_WRITE_FAILED";
          log(
            `Could not keep an uploaded file (${code}${code === error?.code ? "" : `, ${error?.code || error?.name || "error"}`}).`,
          );
          channel.close(code);
        },
      )
      .finally(() => {
        uploads--;
        inFlight -= size;
      });
  }

  return {
    /** The Mux's onOpen (bridge-link.js `handlers.open`). */
    open(channel, message) {
      switch (channel.kind) {
        case "exec":
        case "spawn":
          return run(channel, message);
        case "connect":
          return connect(channel, message);
        case "upload":
          return upload(channel, message);
        default:
          throw bridgeError("DEVICE_BRIDGE_UNSUPPORTED");
      }
    },
    /** `blob.has { sha256 }` -> `{ has }`. */
    blobHas: (message) => ({ has: cache.has(message.sha256) }),
  };
}
