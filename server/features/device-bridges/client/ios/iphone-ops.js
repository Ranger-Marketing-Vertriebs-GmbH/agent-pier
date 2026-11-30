import { spawn as nodeSpawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../../protocol/frames.js";
import { plainName } from "../adb-channels.js";
import { extractZip } from "../zip-extract.js";
import { appCrash, crashCandidates, crashText, readCrashFile } from "./crash-reports.js";
import { signingFailure } from "./devicectl.js";
import { BUNDLE_ID, openInContainer } from "./ios-guards.js";
import { appConsole } from "./iphone-logs.js";
import { readPlist, runTool } from "./simctl.js";

/*
 * What a device bridge does with the apps, files, crash reports and logs of an
 * iPhone plugged into its Mac, through `xcrun devicectl` only (devicectl.js;
 * iphone-channels.js checks what AgentPier asked first). Every devicectl argument
 * is a checked value or the bridge's own; a failure's detail is devicectl's error
 * domain and code, never its words.
 *
 * - `apps`: `device info apps`, the developer's apps (built and signed by a
 *   developer) or with `all` every app; never AgentPier's own runner.
 * - `install`: the blob is a zip whose single top folder is `<Name>.app`
 *   (devices/ios/app-package.js), unpacked into a folder of its own (no links). Its
 *   Info.plist must name a bundle id and `iPhoneOS` among its platforms
 *   (DEVICE_APP_INVALID, DEVICE_APP_WRONG_PLATFORM), and it must carry
 *   `embedded.mobileprovision` (DEVICE_APP_NOT_SIGNED_FOR_DEVICE "unsigned"). The
 *   bridge never signs an app; devicectl's refusal of the signature or profile is
 *   DEVICE_APP_NOT_SIGNED_FOR_DEVICE too. The folder goes in every case.
 * - `launch`: the app with `--terminate-existing` and `--console`, its output kept
 *   (iphone-logs.js); the pid is the app's new process in `device info processes`.
 *   A locked phone launches nothing (DEVICE_LOCKED): iOS would ask for the
 *   passcode first.
 * - `terminate`: devicectl ends processes by pid only, so the app's main process is
 *   found by its bundle path (`device info apps`) in the processes and ended.
 * - `openurl`: the phone's UI driver opens any URL (`driver.openUrl`, Part 4 of the
 *   stage-3 plan; null until then); without it, Safari opens http(s)
 *   (`launch --payload-url`), and another scheme is DEVICE_IPHONE_DRIVER_NOT_READY.
 * - `push` and `pull`: `device copy to|from --domain-type appDataContainer`. The
 *   phone opens the containers of development-signed apps only: a refusal for an
 *   installed App Store app is DEVICE_APP_CONTAINER_UNAVAILABLE, for an app it does
 *   not have DEVICE_APP_NOT_INSTALLED (devicectl's errors do not tell them apart;
 *   `device info apps` does). A pulled file arrives in a run folder of its own and
 *   is opened with O_NOFOLLOW (a link is refused) before it is sent.
 * - `crashes`: `device info files --domain-type systemCrashLogs` lists the phone's
 *   reports (crash-reports.js `crashCandidates`); the app crashes (bug_type 309) of the last 7 days
 *   are copied one at a time, newest first, until `count` match.
 * - `logs`: the console of the apps AgentPier launched (iphone-logs.js).
 *
 * Nothing here uninstalls an app.
 */
const MAX_APPS = 300;
const KILL_MS = 1000;
// devicectl's own limits, within the requests' budgets (protocol/ios-budgets.js).
const INSTALL_TIMEOUT_S = 540;
const COPY_TO_TIMEOUT_S = 150;
const COPY_FROM_TIMEOUT_S = 120;
// How long a launch waits for the app's new process.
export const LAUNCH_PID_MS = 15_000;
const PID_POLL_MS = 250;
const LAUNCH_ENV = JSON.stringify({ OS_ACTIVITY_DT_MODE: "enable" });
const SAFARI = "com.apple.mobilesafari";
// Reports copied from the phone for one `crashes` at most.
const CRASH_COPIES = 40;
const MAX_PLIST_BYTES = 1 << 20;
// Room an install leaves on the disk, besides a few times the app's size.
const INSTALL_RESERVE_BYTES = 1 << 30;
const freeOnDisk = (dir) => {
  const stat = fs.statfsSync(dir);
  return stat.bavail * stat.bsize;
};
const quiet = (stream) => stream.on("error", () => {});

export function iphoneOps({
  devicectl,
  cache,
  runDir,
  run = runTool,
  env = process.env,
  spawn = nodeSpawn,
  consoles = appConsole(),
  driver = null,
  tracker = null,
  now = Date.now,
  freeBytes = freeOnDisk,
  log = () => {},
}) {
  const children = new Map();
  let installing = false;
  const json = (args, options) => devicectl.json(args, options);
  const folder = () => {
    fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
    const dir = path.join(runDir, randomBytes(8).toString("hex"));
    fs.mkdirSync(dir, { mode: 0o700 });
    return dir;
  };
  // A failed call is a reason to look at the phones again at once.
  const lookAgain = () => tracker?.refresh().catch(() => {});

  // App `bundleId` as the phone lists it, or null when it does not have it.
  async function appOf(udid, bundleId) {
    const { apps } = await json([
      "device",
      "info",
      "apps",
      "-d",
      udid,
      "--include-all-apps",
      "--bundle-id",
      bundleId,
    ]);
    const app = (Array.isArray(apps) ? apps : []).find(
      (entry) => entry?.bundleIdentifier === bundleId,
    );
    return app && typeof app.url === "string" ? app : null;
  }

  // The pids of the main process of `app` (its executable directly in its bundle;
  // an extension's lies deeper).
  async function pidsOf(udid, app) {
    const { runningProcesses } = await json(["device", "info", "processes", "-d", udid]);
    return (Array.isArray(runningProcesses) ? runningProcesses : [])
      .filter((entry) => {
        const executable = entry?.executable;
        if (typeof executable !== "string" || !executable.startsWith(app.url))
          return false;
        const rest = executable.slice(app.url.length);
        return rest.length > 0 && !rest.includes("/");
      })
      .map((entry) => entry.processIdentifier)
      .filter((pid) => Number.isSafeInteger(pid) && pid > 0);
  }

  // What a failed container copy means, from what the phone has.
  async function containerFailure(error, udid, bundleId, { reading = false } = {}) {
    lookAgain();
    if (error?.code !== "DEVICE_IPHONE_FAILED") return error;
    let app;
    try {
      app = await appOf(udid, bundleId);
    } catch {
      return error;
    }
    if (!app) return bridgeError("DEVICE_APP_NOT_INSTALLED");
    if (app.builtByDeveloper !== true)
      return bridgeError("DEVICE_APP_CONTAINER_UNAVAILABLE");
    return reading ? bridgeError("DEVICE_FILE_NOT_FOUND") : error;
  }

  async function infoOf(app) {
    const plist = path.join(app, "Info.plist");
    let bytes;
    try {
      const stat = fs.lstatSync(plist);
      if (!stat.isFile() || stat.size > MAX_PLIST_BYTES) throw new Error("not a file");
      bytes = fs.readFileSync(plist);
    } catch {
      throw bridgeError("DEVICE_APP_INVALID");
    }
    try {
      const info = await readPlist(bytes, { run, env });
      if (info && typeof info === "object") return info;
    } catch {}
    throw bridgeError("DEVICE_APP_INVALID");
  }

  // Runs `work(out)` for a channel accepted now: its text on stream 0, then
  // `exit`, or the channel closed with the failure's code.
  function answer(channel, work) {
    const out = channel.stream(0);
    quiet(out);
    work()
      .then(async (text) => {
        if (channel.done) return;
        out.end(text);
        await channel.exitWith({ code: 0 });
      })
      .catch((error) => {
        if (/^DEVICE_IPHONE_/.test(error?.code ?? "")) lookAgain();
        if (!channel.done) channel.close(error?.code ?? "DEVICE_IPHONE_FAILED");
      });
  }

  return {
    children,

    async apps({ udid, all = false }) {
      const { apps } = await json([
        "device",
        "info",
        "apps",
        "-d",
        udid,
        ...(all ? ["--include-all-apps"] : []),
      ]);
      return {
        apps: (Array.isArray(apps) ? apps : [])
          // Never AgentPier's runner, nor an id AgentPier could not name.
          .filter(
            (app) =>
              typeof app?.bundleIdentifier === "string" &&
              BUNDLE_ID.test(app.bundleIdentifier),
          )
          .map((app) => ({
            bundleId: app.bundleIdentifier,
            name: String(app.name || app.bundleIdentifier)
              .replace(/[\u0000-\u001f\u007f]/g, "")
              .slice(0, 100),
            type:
              app.defaultApp === true ||
              (typeof app.url === "string" && app.url.startsWith("file:///Applications/"))
                ? "system"
                : "user",
          }))
          .sort(
            (a, b) =>
              a.name.localeCompare(b.name) || a.bundleId.localeCompare(b.bundleId),
          )
          .slice(0, MAX_APPS),
      };
    },

    async install({ udid, blob }) {
      if (!cache?.has(blob)) throw bridgeError("DEVICE_BRIDGE_BLOB_MISSING");
      if (installing) throw bridgeError("DEVICE_BRIDGE_BUSY");
      installing = true;
      let dir = null;
      try {
        fs.mkdirSync(runDir, { recursive: true, mode: 0o700 });
        const size = fs.statSync(cache.path(blob)).size;
        if (freeBytes(runDir) < INSTALL_RESERVE_BYTES + 4 * size)
          throw bridgeError("DEVICE_BRIDGE_DISK_FULL");
        dir = folder();
        let top;
        try {
          top = await extractZip(cache.path(blob), dir, {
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
        const app = path.join(dir, top);
        const info = await infoOf(app);
        const bundleId = info.CFBundleIdentifier;
        if (typeof bundleId !== "string" || !BUNDLE_ID.test(bundleId))
          throw bridgeError("DEVICE_APP_INVALID");
        const platforms = info.CFBundleSupportedPlatforms;
        if (!Array.isArray(platforms) || !platforms.includes("iPhoneOS"))
          throw bridgeError(
            "DEVICE_APP_WRONG_PLATFORM",
            Array.isArray(platforms)
              ? platforms
                  .filter((name) => typeof name === "string" && /^\w{1,40}$/.test(name))
                  .slice(0, 4)
                  .join(",") || undefined
              : undefined,
          );
        let profile = null;
        try {
          profile = fs.lstatSync(path.join(app, "embedded.mobileprovision"));
        } catch {}
        if (!profile?.isFile())
          throw bridgeError("DEVICE_APP_NOT_SIGNED_FOR_DEVICE", "unsigned");
        try {
          await json(["device", "install", "app", "-d", udid, app], {
            timeoutS: INSTALL_TIMEOUT_S,
          });
        } catch (error) {
          if (signingFailure(error))
            throw bridgeError("DEVICE_APP_NOT_SIGNED_FOR_DEVICE", error.detail);
          throw error;
        }
        return { bundleId };
      } finally {
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
        installing = false;
      }
    },

    async launch({ udid, bundleId }) {
      await devicectl.checkUnlocked(udid);
      const app = await appOf(udid, bundleId);
      if (!app) throw bridgeError("DEVICE_APP_NOT_INSTALLED");
      const before = new Set(await pidsOf(udid, app));
      const key = `${udid} ${bundleId}`;
      children.get(key)?.kill("SIGTERM");
      const command = devicectl.child([
        "device",
        "process",
        "launch",
        "-d",
        udid,
        "--terminate-existing",
        "--console",
        "--environment-variables",
        LAUNCH_ENV,
        bundleId,
      ]);
      const child = spawn(command.command, command.argv, {
        env: command.env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.set(key, child);
      const sink = consoles.feed(udid, bundleId);
      child.stdout.on("data", (chunk) => sink.write(chunk));
      child.stderr.on("data", (chunk) => sink.write(chunk));
      let ended = null;
      const exit = new Promise((resolve) => {
        const done = (code) => {
          if (ended) return;
          sink.end();
          if (children.get(key) === child) children.delete(key);
          try {
            command.answer(code);
            ended = { ok: true };
          } catch (error) {
            ended = { ok: false, error };
          }
          resolve();
        };
        child.once("error", () => done(-1));
        child.once("close", (code) => done(code));
      });
      // The app's new process, while the console lives.
      const until = now() + LAUNCH_PID_MS;
      while (now() < until) {
        if (ended && !ended.ok) {
          lookAgain();
          throw ended.error;
        }
        const pids = (await pidsOf(udid, app)).filter((pid) => !before.has(pid));
        if (pids.length) return { pid: Math.max(...pids) };
        if (ended) break;
        await Promise.race([
          exit,
          new Promise((resolve) => setTimeout(resolve, PID_POLL_MS).unref?.()),
        ]);
      }
      if (ended && !ended.ok) throw ended.error;
      // Launched and ended at once, or slower to show than we wait.
      return { pid: null };
    },

    async terminate({ udid, bundleId }) {
      const app = await appOf(udid, bundleId);
      if (!app) throw bridgeError("DEVICE_APP_NOT_INSTALLED");
      const pids = await pidsOf(udid, app);
      if (!pids.length) return { stopped: false };
      let failed = null;
      for (const pid of pids)
        try {
          await json([
            "device",
            "process",
            "terminate",
            "-d",
            udid,
            "--pid",
            String(pid),
          ]);
        } catch (error) {
          failed ??= error;
        }
      // A process that ended by itself meanwhile is stopped all the same.
      if (failed && (await pidsOf(udid, app)).length) throw failed;
      return { stopped: true };
    },

    async openurl({ udid, url }) {
      if (driver && (await driver.openUrl(udid, url))) return {};
      if (!/^https?:/i.test(url)) throw bridgeError("DEVICE_IPHONE_DRIVER_NOT_READY");
      await devicectl.checkUnlocked(udid);
      await json([
        "device",
        "process",
        "launch",
        "-d",
        udid,
        "--payload-url",
        url,
        SAFARI,
      ]);
      return {};
    },

    async push({ udid, bundleId, path: devicePath, blob }) {
      if (!cache?.has(blob)) throw bridgeError("DEVICE_BRIDGE_BLOB_MISSING");
      const source = cache.path(blob);
      try {
        await json(
          [
            "device",
            "copy",
            "to",
            "-d",
            udid,
            "--domain-type",
            "appDataContainer",
            "--domain-identifier",
            bundleId,
            "--source",
            source,
            "--destination",
            devicePath,
          ],
          { timeoutS: COPY_TO_TIMEOUT_S },
        );
      } catch (error) {
        throw await containerFailure(error, udid, bundleId);
      }
      return { bytes: fs.statSync(source).size };
    },

    /** `pull { bundleId, path, maxBytes }`: the file's bytes on stream 0. */
    pull(channel, { udid, bundleId, path: devicePath, maxBytes }) {
      const out = channel.stream(0);
      quiet(out);
      (async () => {
        const dir = folder();
        let opened;
        try {
          try {
            await json(
              [
                "device",
                "copy",
                "from",
                "-d",
                udid,
                "--domain-type",
                "appDataContainer",
                "--domain-identifier",
                bundleId,
                "--source",
                devicePath,
                "--destination",
                path.join(dir, "pulled"),
              ],
              { timeoutS: COPY_FROM_TIMEOUT_S },
            );
          } catch (error) {
            throw await containerFailure(error, udid, bundleId, { reading: true });
          }
          opened = openInContainer(dir, "pulled");
        } finally {
          // An open file stays readable.
          fs.rmSync(dir, { recursive: true, force: true });
        }
        if (opened.size > maxBytes) {
          fs.closeSync(opened.fd);
          throw bridgeError("DEVICE_FILE_TOO_LARGE");
        }
        return opened.fd;
      })().then(
        (fd) => {
          if (channel.done) return fs.closeSync(fd);
          const input = fs.createReadStream(null, { fd });
          let bytes = 0;
          input.on("data", (chunk) => {
            bytes += chunk.length;
            if (bytes > maxBytes) {
              input.destroy();
              channel.close("DEVICE_FILE_TOO_LARGE");
            }
          });
          channel.closed.then(() => input.destroy());
          input.pipe(out);
          input.once("error", () => channel.close("DEVICE_IPHONE_FAILED"));
          input.once("end", () => channel.exitWith({ code: 0 }).catch(() => {}));
        },
        (error) => {
          if (!channel.done) channel.close(error?.code ?? "DEVICE_IPHONE_FAILED");
        },
      );
    },

    /** `crashes { bundleId?, count, maxBytes }`: one JSON line per report, newest first. */
    crashes(channel, { udid, bundleId, count, maxBytes }) {
      answer(channel, async () => {
        const { files } = await json([
          "device",
          "info",
          "files",
          "-d",
          udid,
          "--domain-type",
          "systemCrashLogs",
        ]);
        const candidates = crashCandidates(files, { now: now() }).slice(0, CRASH_COPIES);
        const dir = folder();
        const reports = [];
        try {
          for (const [index, candidate] of candidates.entries()) {
            if (reports.length >= count || channel.done) break;
            const copy = path.join(dir, `${index}.ips`);
            try {
              await json([
                "device",
                "copy",
                "from",
                "-d",
                udid,
                "--domain-type",
                "systemCrashLogs",
                "--source",
                candidate.path,
                "--destination",
                copy,
              ]);
            } catch (error) {
              // The phone went: the answer is that, not fewer reports.
              if (error?.code !== "DEVICE_IPHONE_FAILED") throw error;
              log(`Could not copy a crash report from an iPhone (${error.detail}).`);
              continue;
            }
            const report = readCrashFile(copy, { bundleId, accept: appCrash });
            fs.rmSync(copy, { force: true });
            if (report)
              reports.push({
                name: candidate.name,
                modifiedAt: new Date(candidate.at).toISOString(),
                bytes: candidate.size,
                truncated: report.truncated,
                text: report.text,
              });
          }
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
        return crashText(reports, maxBytes);
      });
    },

    /** `logs { bundleId?, maxBytes }`: the console lines kept, their last maxBytes. */
    logs(channel, { udid, bundleId, maxBytes }) {
      answer(channel, async () => {
        const text = Buffer.from(consoles.read(udid, bundleId));
        if (text.length <= maxBytes) return text;
        // Whole lines only.
        const tail = text.subarray(text.length - maxBytes);
        const start = tail.indexOf(0x0a);
        return start < 0 ? Buffer.alloc(0) : tail.subarray(start + 1);
      });
    },

    /** Ends the consoles of launched apps (the bridge stops). */
    stopAll() {
      for (const child of children.values()) {
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), KILL_MS).unref();
      }
      children.clear();
    },
  };
}
