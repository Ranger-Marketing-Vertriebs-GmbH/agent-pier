import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { bridgeError } from "../../protocol/frames.js";
import { plainName } from "../adb-channels.js";
import { extractZip } from "../zip-extract.js";
import { BUNDLE_ID, checkBundleId, openInContainer } from "./ios-guards.js";

/*
 * What a device bridge does with its Mac's simulators, through `xcrun simctl`
 * only (ios-channels.js checks what AgentPier asked first). Every call has its own
 * time limit. A simctl call that fails is answered by what the simulator is now:
 * DEVICE_SIMULATOR_MISSING when it is gone, DEVICE_NOT_RUNNING when it is not
 * booted, DEVICE_APP_NOT_INSTALLED for an app it does not have, and otherwise
 * DEVICE_SIMULATOR_FAILED with simctl's first line as the detail.
 *
 * - Lifecycle (create, boot, shutdown, erase, delete) runs one at a time per
 *   simulator and refreshes the tracker after each.
 * - `install` takes a blob: a zip whose single top folder is `<Name>.app`
 *   (devices/ios/app-package.js makes it from an `.app`, a `.zip` or an `.ipa`). It is
 *   unpacked into a folder of its own (no links), its Info.plist must name a bundle
 *   id and `iPhoneSimulator` among its platforms (DEVICE_APP_INVALID,
 *   DEVICE_APP_WRONG_PLATFORM), and only then is it installed.
 * - Files are only inside one app's data container (ios-guards.js).
 * - Crash reports are the Mac's `~/Library/Logs/DiagnosticReports/*.ips` of the last
 *   7 days whose crashed process ran from this simulator's folder (`procPath`
 *   below `…/CoreSimulator/Devices/<udid>/`), so never another program's or another
 *   simulator's.
 */
const TIMEOUTS = {
  create: 60_000,
  boot: 120_000,
  shutdown: 60_000,
  erase: 120_000,
  delete: 60_000,
  launch: 60_000,
  install: 300_000,
  short: 30_000,
};
export const OP_TIMEOUTS = Object.freeze({ ...TIMEOUTS });
// What the bridge allows itself, whatever AgentPier asks: simulators it created,
// and of those, booted at once (DEVICE_LIMIT_TOTAL, DEVICE_LIMIT_RUNNING).
export const MAX_CREATED = 5;
export const MAX_BOOTED = 3;
// Room an install leaves on the disk, besides a few times the app's size.
const INSTALL_RESERVE_BYTES = 1 << 30;
const freeOnDisk = (dir) => {
  const stat = fs.statfsSync(dir);
  return stat.bavail * stat.bsize;
};
const MAX_APPS = 300;
const CRASH_DAYS = 7;
const CRASH_CANDIDATES = 200;
const CRASH_FILE_BYTES = 4 << 20;
const KILL_MS = 1000;

const firstLine = (text) =>
  String(text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean)
    ?.slice(0, 200) ?? "";
const quiet = (stream) => stream.on("error", () => {});
// A failed simctl answer as the error `failure` reads.
const simctlError = (answer) =>
  Object.assign(bridgeError("DEVICE_SIMULATOR_FAILED"), {
    exitCode: answer.code,
    stderr: answer.stderr,
  });
const CRASH_HEAD_BYTES = 64 << 10;

export function simulatorOps({
  simctl,
  tracker,
  created,
  cache,
  runDir,
  diagnostics,
  spawn = nodeSpawn,
  now = Date.now,
  freeBytes = freeOnDisk,
  log = () => {},
}) {
  const queues = new Map();
  // The simulators this bridge booted (or is booting), and whether an install runs.
  const booted = new Set();
  const booting = new Set();
  let installing = false;
  // Running simulators the bridge answers for: those it booted this run, and those
  // it created (booted by an earlier run, before a restart).
  const runningOwn = () => {
    const up = (udid) =>
      booting.has(udid) || ["booted", "booting"].includes(tracker.get(udid)?.state);
    for (const udid of booted) if (!up(udid)) booted.delete(udid);
    return new Set([...booted, ...created.list().filter(up)]).size;
  };
  const children = new Set();
  // One lifecycle operation at a time per simulator.
  const serial = (udid, work) => {
    const before = queues.get(udid) ?? Promise.resolve();
    const next = before.catch(() => {}).then(work);
    const tail = next.catch(() => {});
    queues.set(udid, tail);
    tail.then(() => queues.get(udid) === tail && queues.delete(udid));
    return next;
  };

  // What a failed simctl call means, from what the simulator is now.
  async function failure(error, udid, { booted = false, bundleId = null } = {}) {
    if (error?.code && error.code !== "DEVICE_SIMULATOR_FAILED") return error;
    const line = firstLine(error?.stderr);
    if (udid) {
      await tracker.refresh().catch(() => {});
      const current = tracker.get(udid);
      if (!current) return bridgeError("DEVICE_SIMULATOR_MISSING");
      if (booted && current.state !== "booted") return bridgeError("DEVICE_NOT_RUNNING");
      if (bundleId && !(await installed(udid, bundleId)))
        return bridgeError("DEVICE_APP_NOT_INSTALLED");
    }
    log(`simctl failed (${error?.exitCode ?? "?"}): ${line || "no message"}`);
    return bridgeError("DEVICE_SIMULATOR_FAILED", line || undefined);
  }

  const call = async (args, timeoutMs, context = {}) => {
    try {
      return await simctl.text(args, { timeoutMs });
    } catch (error) {
      throw await failure(error, context.udid, context);
    }
  };

  async function installed(udid, bundleId) {
    const answer = await simctl.run(["get_app_container", udid, bundleId, "app"], {
      timeoutMs: TIMEOUTS.short,
    });
    return answer.code === 0;
  }

  async function dataContainer(udid, bundleId) {
    checkBundleId(bundleId);
    const answer = await simctl.run(["get_app_container", udid, bundleId, "data"], {
      timeoutMs: TIMEOUTS.short,
    });
    if (answer.code !== 0)
      throw await failure(simctlError(answer), udid, { booted: true, bundleId });
    const dir = answer.stdout.trim();
    if (!path.isAbsolute(dir)) throw bridgeError("DEVICE_APP_NOT_INSTALLED");
    return dir;
  }

  const refreshed = async (answer = {}) => {
    await tracker.refresh().catch(() => {});
    return answer;
  };

  // Runs a simctl process whose stdout goes to `out`, at most `maxBytes` of it;
  // resolves `{ code, bytes, cut }`. The channel's end kills it.
  function relay(channel, args, out, maxBytes) {
    const child = spawn(simctl.tools.xcrun, simctl.argv(args), {
      env: simctl.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children.add(child);
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 4096) stderr += chunk;
    });
    let bytes = 0;
    let cut = false;
    child.stdout.on("data", (chunk) => {
      if (cut) return;
      if (bytes + chunk.length > maxBytes) {
        cut = true;
        out.write(chunk.subarray(0, maxBytes - bytes));
        bytes = maxBytes;
        child.kill("SIGTERM");
        return;
      }
      bytes += chunk.length;
      if (!out.write(chunk)) {
        child.stdout.pause();
        out.once("drain", () => child.stdout.resume());
      }
    });
    let exited = false;
    channel.closed.then(() => {
      if (exited) return;
      child.kill("SIGTERM");
      setTimeout(() => !exited && child.kill("SIGKILL"), KILL_MS).unref();
    });
    return new Promise((resolve, reject) => {
      child.once("error", (error) => {
        exited = true;
        children.delete(child);
        reject(Object.assign(bridgeError("DEVICE_SIMULATOR_FAILED"), { cause: error }));
      });
      child.once("close", (code) => {
        exited = true;
        children.delete(child);
        resolve({ code: cut ? 0 : code, bytes, cut, stderr });
      });
    });
  }

  // Ends channel `channel` after a relay: its bytes, then `exit`, or the failure.
  async function finish(channel, out, running, udid, context) {
    try {
      const result = await running;
      if (channel.done) return;
      if (result.code !== 0) {
        const error = await failure(simctlError(result), udid, context);
        channel.close(error.code);
        return;
      }
      out.end();
      await channel.exitWith({ code: 0 });
    } catch (error) {
      if (!channel.done) channel.close(error?.code ?? "DEVICE_SIMULATOR_FAILED");
    }
  }

  return {
    children,

    async create({ name, deviceType, runtime }) {
      if (created.list().length >= MAX_CREATED) throw bridgeError("DEVICE_LIMIT_TOTAL");
      const output = await call(["create", name, deviceType, runtime], TIMEOUTS.create);
      const udid = output.trim();
      if (!/^[0-9A-F-]{36}$/.test(udid)) throw bridgeError("DEVICE_SIMULATOR_FAILED");
      // Written before the answer: a bridge that ends now still knows it is its own.
      created.add(udid);
      return refreshed({ udid });
    },

    boot: ({ udid }) =>
      serial(udid, async () => {
        if (tracker.get(udid)?.state === "booted") return {};
        if (!booted.has(udid) && runningOwn() >= MAX_BOOTED) {
          // One may have been shut down in Simulator.app since the last poll.
          await tracker.refresh().catch(() => {});
          if (runningOwn() >= MAX_BOOTED) throw bridgeError("DEVICE_LIMIT_RUNNING");
        }
        booted.add(udid);
        booting.add(udid);
        try {
          await call(["bootstatus", udid, "-b"], TIMEOUTS.boot, { udid });
        } finally {
          booting.delete(udid);
        }
        return refreshed({});
      }),

    shutdown: ({ udid }) =>
      serial(udid, async () => {
        await tracker.refresh().catch(() => {});
        if (tracker.get(udid)?.state === "shutdown") return {};
        await call(["shutdown", udid], TIMEOUTS.shutdown, { udid });
        return refreshed({});
      }),

    erase: ({ udid }) =>
      serial(udid, async () => {
        await tracker.refresh().catch(() => {});
        if (tracker.get(udid)?.state !== "shutdown")
          await call(["shutdown", udid], TIMEOUTS.shutdown, { udid }).catch(
            async (error) => {
              await tracker.refresh().catch(() => {});
              if (tracker.get(udid)?.state !== "shutdown") throw error;
            },
          );
        await call(["erase", udid], TIMEOUTS.erase, { udid });
        return refreshed({});
      }),

    delete: ({ udid }) =>
      serial(udid, async () => {
        await tracker.refresh().catch(() => {});
        if (tracker.get(udid) && tracker.get(udid).state !== "shutdown")
          await call(["shutdown", udid], TIMEOUTS.shutdown, { udid }).catch(() => {});
        await call(["delete", udid], TIMEOUTS.delete, { udid });
        created.remove(udid);
        return refreshed({});
      }),

    async launch({ udid, bundleId }) {
      const output = await call(
        ["launch", "--terminate-running-process", udid, bundleId],
        TIMEOUTS.launch,
        { udid, booted: true, bundleId },
      );
      const pid = Number.parseInt(/:\s*(\d+)\s*$/m.exec(output)?.[1] ?? "", 10);
      return { pid: Number.isSafeInteger(pid) ? pid : null };
    },

    async terminate({ udid, bundleId }) {
      const answer = await simctl.run(["terminate", udid, bundleId], {
        timeoutMs: TIMEOUTS.short,
      });
      if (answer.code === 0) return { stopped: true };
      const error = await failure(simctlError(answer), udid, { booted: true, bundleId });
      // An app that does not run is stopped already.
      if (error.code === "DEVICE_SIMULATOR_FAILED") return { stopped: false };
      throw error;
    },

    async openurl({ udid, url }) {
      await call(["openurl", udid, url], TIMEOUTS.short, { udid, booted: true });
      return {};
    },

    async apps({ udid, all = false }) {
      let listed;
      try {
        listed = await simctl.plist(["listapps", udid], { timeoutMs: TIMEOUTS.short });
      } catch (error) {
        throw await failure(error, udid, { booted: true });
      }
      const apps = Object.values(listed && typeof listed === "object" ? listed : {})
        .filter(
          (app) =>
            app &&
            typeof app.CFBundleIdentifier === "string" &&
            (all === true || app.ApplicationType === "User"),
        )
        .map((app) => ({
          bundleId: app.CFBundleIdentifier.slice(0, 200),
          name: String(
            app.CFBundleDisplayName || app.CFBundleName || app.CFBundleIdentifier,
          ).slice(0, 100),
          type: app.ApplicationType === "User" ? "user" : "system",
        }))
        .sort(
          (a, b) => a.name.localeCompare(b.name) || a.bundleId.localeCompare(b.bundleId),
        )
        .slice(0, MAX_APPS);
      return { apps };
    },

    /** "user" or "system" for an app the simulator has, else null. */
    async appType(udid, bundleId) {
      const { apps } = await this.apps({ udid, all: true });
      return apps.find((app) => app.bundleId === bundleId)?.type ?? null;
    },

    async install({ udid, blob }) {
      if (!cache.has(blob)) throw bridgeError("DEVICE_BRIDGE_BLOB_MISSING");
      if (installing) throw bridgeError("DEVICE_BRIDGE_BUSY");
      installing = true;
      fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
      const folder = path.join(runDir, randomBytes(8).toString("hex"));
      try {
        const size = fs.statSync(cache.path(blob)).size;
        if (freeBytes(runDir) < INSTALL_RESERVE_BYTES + 4 * size)
          throw bridgeError("DEVICE_BRIDGE_DISK_FULL");
        fs.mkdirSync(folder, { mode: 0o700 });
        let top;
        try {
          top = await extractZip(cache.path(blob), folder, {
            top: null,
            maxFiles: 50_000,
            maxBytes: 2 ** 31,
          });
        } catch (error) {
          if (["ENOSPC", "EDQUOT"].includes(error?.code))
            throw bridgeError("DEVICE_BRIDGE_DISK_FULL");
          throw bridgeError("DEVICE_APP_INVALID");
        }
        if (!plainName(top) || !top.endsWith(".app") || top === ".app")
          throw bridgeError("DEVICE_APP_INVALID");
        const app = path.join(folder, top);
        const bundleId = await infoValue(app, "CFBundleIdentifier", "raw");
        if (typeof bundleId !== "string" || !BUNDLE_ID.test(bundleId))
          throw bridgeError("DEVICE_APP_INVALID");
        const platforms = await infoValue(app, "CFBundleSupportedPlatforms", "json");
        if (!Array.isArray(platforms) || !platforms.includes("iPhoneSimulator"))
          throw bridgeError(
            "DEVICE_APP_WRONG_PLATFORM",
            Array.isArray(platforms) ? platforms.slice(0, 4).join(",") : undefined,
          );
        await call(["install", udid, app], TIMEOUTS.install, { udid, booted: true });
        return { bundleId };
      } finally {
        fs.rmSync(folder, { recursive: true, force: true });
        installing = false;
      }
    },

    async push({ udid, bundleId, path: devicePath, blob }) {
      if (!cache.has(blob)) throw bridgeError("DEVICE_BRIDGE_BLOB_MISSING");
      const container = await dataContainer(udid, bundleId);
      const { fd } = openInContainer(container, devicePath, { write: true });
      const target = fs.createWriteStream(null, { fd });
      try {
        await pipeline(fs.createReadStream(cache.path(blob)), target);
        return { bytes: target.bytesWritten };
      } catch (error) {
        if (["ENOSPC", "EDQUOT"].includes(error?.code))
          throw bridgeError("DEVICE_BRIDGE_DISK_FULL");
        throw bridgeError("DEVICE_SIMULATOR_FAILED", "the file could not be written");
      }
    },

    /** `screenshot { type }` on an `ios` channel: the picture on stream 0. */
    screenshot(channel, { udid, type }) {
      const out = channel.stream(0);
      quiet(out);
      const running = relay(
        channel,
        ["io", udid, "screenshot", `--type=${type}`, "-"],
        out,
        64 << 20,
      );
      finish(channel, out, running, udid, { booted: true });
    },

    /** `logs { predicate, last, maxBytes }`: `log show` on stream 0, cut at maxBytes. */
    logs(channel, { udid, predicate, last, maxBytes }) {
      const out = channel.stream(0);
      quiet(out);
      const args = ["spawn", udid, "log", "show", "--style", "compact", "--last", last];
      if (predicate) args.push("--predicate", predicate);
      const running = relay(channel, args, out, maxBytes);
      finish(channel, out, running, udid, { booted: true });
    },

    /** `pull { bundleId, path, maxBytes }`: the file's bytes on stream 0. */
    async pull(channel, { udid, bundleId, path: devicePath, maxBytes }) {
      const container = await dataContainer(udid, bundleId);
      const { fd, size } = openInContainer(container, devicePath);
      if (size > maxBytes) {
        fs.closeSync(fd);
        throw bridgeError("DEVICE_FILE_TOO_LARGE");
      }
      const out = channel.stream(0);
      quiet(out);
      const input = fs.createReadStream(null, { fd });
      let bytes = 0;
      input.on("data", (chunk) => {
        bytes += chunk.length;
        // It grew while being read.
        if (bytes > maxBytes) {
          input.destroy();
          channel.close("DEVICE_FILE_TOO_LARGE");
        }
      });
      channel.closed.then(() => input.destroy());
      input.pipe(out);
      input.once("error", () => channel.close("DEVICE_SIMULATOR_FAILED"));
      input.once("end", () => channel.exitWith({ code: 0 }).catch(() => {}));
    },

    /** `crashes { bundleId?, count, maxBytes }`: one JSON line per report, newest first. */
    crashes(channel, { udid, bundleId, count, maxBytes }) {
      const reports = crashReports({ diagnostics, udid, bundleId, count, now: now() });
      let text = "";
      for (const report of reports) {
        const line = `${JSON.stringify(report)}\n`;
        if (Buffer.byteLength(text) + Buffer.byteLength(line) <= maxBytes) {
          text += line;
          continue;
        }
        const room = maxBytes - Buffer.byteLength(text) - 200;
        if (room > 0) {
          const cut = { ...report, text: report.text.slice(0, room), truncated: true };
          const shortLine = `${JSON.stringify(cut)}\n`;
          if (Buffer.byteLength(text) + Buffer.byteLength(shortLine) <= maxBytes)
            text += shortLine;
        }
        break;
      }
      const out = channel.stream(0);
      quiet(out);
      out.end(text);
      channel.exitWith({ code: 0 }).catch(() => {});
    },

    /** Ends what still runs (the bridge stops). */
    stopAll() {
      for (const child of children) child.kill("SIGKILL");
    },
  };

  async function infoValue(app, key, format) {
    const plist = path.join(app, "Info.plist");
    let stat;
    try {
      stat = fs.lstatSync(plist);
    } catch {
      throw bridgeError("DEVICE_APP_INVALID");
    }
    if (!stat.isFile()) throw bridgeError("DEVICE_APP_INVALID");
    const answer = await simctl.exec(simctl.tools.plutil, [
      "-extract",
      key,
      format,
      "-o",
      "-",
      plist,
    ]);
    if (answer.code !== 0) return undefined;
    if (format === "raw") return answer.stdout.trim();
    try {
      return JSON.parse(answer.stdout);
    } catch {
      return undefined;
    }
  }
}

function readUpTo(fd, max) {
  const buffer = Buffer.alloc(max);
  let read = 0;
  while (read < max) {
    const n = fs.readSync(fd, buffer, read, max - read, read);
    if (!n) break;
    read += n;
  }
  return buffer.subarray(0, read);
}

/**
 * The crash reports of simulator `udid`: `.ips` files (no links) of the last 7 days
 * in `diagnostics` that contain `/Devices/<udid>/`, with `bundleId` only those whose
 * first line's `bundleID` is it; newest first, at most `count`. Each is
 * `{ name, modifiedAt, bytes, truncated, text }` (text cut at 4 MiB).
 */
export function crashReports({ diagnostics, udid, bundleId, count, now = Date.now() }) {
  let names;
  try {
    names = fs.readdirSync(diagnostics);
  } catch {
    return [];
  }
  const since = now - CRASH_DAYS * 24 * 60 * 60_000;
  const candidates = [];
  for (const name of names) {
    if (!name.endsWith(".ips") || !plainName(name)) continue;
    try {
      const stat = fs.lstatSync(path.join(diagnostics, name));
      if (stat.isFile() && stat.mtimeMs >= since)
        candidates.push({ name, at: stat.mtimeMs, size: stat.size });
    } catch {}
  }
  candidates.sort((a, b) => b.at - a.at);
  // The crashed process ran from this simulator's folder.
  const ranHere = (head) => {
    const raw = /"procPath"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head)?.[1];
    let procPath = null;
    try {
      procPath = raw === undefined ? null : JSON.parse(`"${raw}"`);
    } catch {}
    return (
      typeof procPath === "string" &&
      new RegExp(`^/.+/Library/Developer/CoreSimulator/Devices/${udid}/`).test(procPath)
    );
  };
  const found = [];
  for (const entry of candidates.slice(0, CRASH_CANDIDATES)) {
    if (found.length >= count) break;
    let text;
    try {
      const fd = fs.openSync(
        path.join(diagnostics, entry.name),
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
      );
      try {
        // The simulator's folder and the header are near the start of a report;
        // only a report that names them is read further.
        const head = readUpTo(fd, CRASH_HEAD_BYTES).toString("utf8");
        if (!ranHere(head)) continue;
        if (bundleId) {
          let header = null;
          try {
            header = JSON.parse(head.slice(0, head.indexOf("\n")));
          } catch {}
          if (header?.bundleID !== bundleId) continue;
        }
        text = readUpTo(fd, CRASH_FILE_BYTES).toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }
    found.push({
      name: entry.name,
      modifiedAt: new Date(entry.at).toISOString(),
      bytes: entry.size,
      truncated: entry.size > CRASH_FILE_BYTES,
      text,
    });
  }
  return found;
}
