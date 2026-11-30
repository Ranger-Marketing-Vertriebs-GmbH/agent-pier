import { execFileSync, spawn as spawnChild } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { xcodeTools } from "./simctl.js";

/*
 * `xcodebuild` as the device bridge runs it for real iPhones: WebDriverAgent's
 * signed build (wda-device-build.js) and the test session that runs it on a phone
 * (iphone-runner.js). Both take minutes or live long, so it is spawned, not run
 * to its end like the short tool calls of simctl.js.
 *
 * - A clean environment: the bridge's HOME, USER, LOGNAME and TMPDIR, the Xcode's
 *   DEVELOPER_DIR, PATH with `$DEVELOPER_DIR/usr/bin` first (xcodebuild's
 *   diagnostics look for devicectl there) and the system folders, LANG
 *   en_US.UTF-8 (its messages are matched), plus `extra` (the TEST_RUNNER_*
 *   variables of a test session). Nothing else of the bridge's environment, such
 *   as DEVICECTL_CHILD_* or a test's secrets, reaches it.
 * - Its own process group, so `stop()` ends xcodebuild and what it started
 *   (codesign, the test session's helpers) together: SIGTERM, then SIGKILL after
 *   STOP_GRACE_MS. Nothing else on the Mac is signalled.
 * - `endStray(folder)` ends what is left after it of processes whose command line
 *   names `folder`, a folder of the bridge's own (the build's derived data): a
 *   codesign started through a helper may have left the process group.
 * - Its output, stdout and stderr, goes line by line to `onLine`, and its last
 *   `maxLogBytes` to `logFile` when it ends. That file stays on the Mac: it names
 *   the Mac's paths, the team and the phone.
 */
export const KEPT_ENV = Object.freeze(["HOME", "USER", "LOGNAME", "TMPDIR"]);
export const STOP_GRACE_MS = 5000;
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const MAX_LINE = 4096;

/** The environment xcodebuild runs with: `env`'s kept names, the Xcode, `extra`. */
export function xcodebuildEnv(env = process.env, extra = {}) {
  const clean = {};
  for (const name of KEPT_ENV) if (typeof env[name] === "string") clean[name] = env[name];
  const developerDir = env.DEVELOPER_DIR;
  if (developerDir) clean.DEVELOPER_DIR = developerDir;
  clean.PATH = developerDir ? `${developerDir}/usr/bin:${SYSTEM_PATH}` : SYSTEM_PATH;
  clean.LANG = "en_US.UTF-8";
  return { ...clean, ...extra };
}

/**
 * Starts `xcodebuild args` in `cwd`. Resolves at once to `{ pid, exited, stop,
 * tail, quietMs }`: `exited` resolves `{ code, signal }` (code -1 when it could
 * not start), `tail()` is the output kept so far, `quietMs()` how long it has
 * printed nothing.
 */
export function startXcodebuild({
  env = process.env,
  extra = {},
  args,
  cwd,
  logFile = null,
  maxLogBytes = 1 << 20,
  onLine = () => {},
  spawn = spawnChild,
  now = Date.now,
}) {
  const tools = xcodeTools(env);
  let child;
  let kept = "";
  let partial = "";
  let lastOutput = now();
  let done = false;
  const keep = (text) => {
    kept += text;
    if (kept.length > maxLogBytes) kept = kept.slice(-maxLogBytes);
  };
  const take = (chunk) => {
    const text = chunk.toString("utf8");
    lastOutput = now();
    keep(text);
    partial += text;
    const lines = partial.split("\n");
    partial = lines.pop().slice(-MAX_LINE);
    for (const line of lines)
      try {
        onLine(line.slice(0, MAX_LINE));
      } catch {}
  };
  const exited = new Promise((resolve) => {
    try {
      child = spawn(tools.xcodebuild, args, {
        env: xcodebuildEnv(env, extra),
        cwd,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      keep(`could not start xcodebuild: ${error?.code || error?.message}\n`);
      resolve({ code: -1, signal: null });
      return;
    }
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    child.once("error", (error) => {
      keep(`could not start xcodebuild: ${error?.code || error?.message}\n`);
      resolve({ code: -1, signal: null });
    });
    child.once("close", (code, signal) =>
      resolve({ code: Number.isInteger(code) ? code : -1, signal: signal ?? null }),
    );
  }).then((result) => {
    done = true;
    if (partial)
      try {
        onLine(partial);
      } catch {}
    if (logFile)
      try {
        fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
        fs.writeFileSync(logFile, kept, { mode: 0o600 });
      } catch {}
    return result;
  });
  const signalGroup = (signal) => {
    if (!child?.pid) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      try {
        child.kill(signal);
      } catch {}
    }
  };
  return {
    pid: child?.pid ?? null,
    exited,
    tail: () => kept,
    quietMs: () => now() - lastOutput,
    /** Ends xcodebuild and its process group; resolves once it exited. */
    stop() {
      if (done) return exited;
      signalGroup("SIGTERM");
      const late = setTimeout(() => signalGroup("SIGKILL"), STOP_GRACE_MS);
      late.unref?.();
      return exited.finally(() => clearTimeout(late));
    },
  };
}

// Every process of the Mac this user may see, `[{ pid, args }]`.
const allProcesses = () =>
  execFileSync("ps", ["-ax", "-o", "pid=,args="], {
    encoding: "utf8",
    maxBuffer: 16 << 20,
    stdio: ["ignore", "pipe", "ignore"],
  })
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), args: match[2] }));

/**
 * Ends (SIGKILL) the processes other than this one whose command line names
 * `folder`, an absolute folder of the bridge's own; resolves how many.
 */
export function endStray(folder, { processes = allProcesses } = {}) {
  if (!path.isAbsolute(folder) || folder.length < 8) return 0;
  let list = [];
  try {
    list = processes();
  } catch {
    return 0;
  }
  let ended = 0;
  for (const { pid, args } of list)
    if (pid !== process.pid && pid > 1 && args.includes(`${folder}/`))
      try {
        process.kill(pid, "SIGKILL");
        ended++;
      } catch {}
  return ended;
}
