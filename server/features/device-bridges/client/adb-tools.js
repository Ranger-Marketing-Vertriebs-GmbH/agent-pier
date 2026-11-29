import { execFile, execFileSync, spawn as nodeSpawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { androidManifest, androidPlatform } from "../../devices/android-manifest.js";
import { adbOpen, serverVersion } from "./adb-wire.js";
import { extractZip } from "./zip-extract.js";

/*
 * adb on a device bridge computer: which binary runs, and the bridge's own adb
 * server.
 *
 * - The bridge never touches the computer's own adb setup: its server listens on a
 *   private loopback port (AGENTPIER_DEVICE_BRIDGE_ADB_PORT, 47680 by default; never
 *   adb's 5037), and every adb process runs with a HOME of the bridge's own
 *   (`<config folder>/adb`), so its keys are not `~/.android/adbkey` and a phone
 *   asks once to allow USB debugging for this bridge. Android Studio's server, if
 *   one runs, is neither asked nor stopped.
 * - The binary: a system adb (`$ANDROID_HOME/platform-tools`,
 *   `$ANDROID_SDK_ROOT/platform-tools`, then `PATH`) only when its platform-tools
 *   version is the pinned one (android-manifest.js, bundled into the client, so a
 *   new pin reaches bridges by self-update), else the pinned platform-tools in the
 *   bridge's cache. Those are downloaded from Google (dl.google.com, SHA-256 and
 *   size checked) only after the owner accepted Google's terms at pairing
 *   (`--accept-android-terms`, config `androidTerms`), and exist for darwin-arm64
 *   and linux-x64 only.
 * - The server runs as a child (`adb -L tcp:localhost:<port> server nodaemon`) and
 *   ends with the bridge, so a stopped bridge holds no phone. Its pid and port are
 *   noted in `<adb home>/server.json`; a server left on the port by a bridge of
 *   this home that died is asked to end (`kill-server` on that private port)
 *   before a new one starts. A server on the port that this home's note does not
 *   name (a second bridge home on the computer, another program) is left alone
 *   and the bridge serves no phones: ADB_PORT_IN_USE.
 *
 * `problem` says why phones cannot be served: ADB_TERMS_NOT_ACCEPTED,
 * ADB_PLATFORM_UNSUPPORTED (no pinned build and no system adb of the pinned
 * version), ADB_VERSION_MISMATCH (a system adb of another version, nothing to
 * download it with), ADB_DOWNLOADING (the pinned tools are being fetched),
 * ADB_DOWNLOAD_FAILED, ADB_PORT_IN_USE, ADB_SERVER_FAILED, ADB_SETUP_FAILED (its
 * folders could not be made).
 */
export const ADB_PORT = 47680;
const VERSION_TIMEOUT_MS = 10_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;

/** The private adb server port: AGENTPIER_DEVICE_BRIDGE_ADB_PORT or 47680. */
export function adbPort(env = process.env) {
  const asked = Number(env.AGENTPIER_DEVICE_BRIDGE_ADB_PORT);
  return Number.isInteger(asked) && asked >= 1024 && asked <= 65535 && asked !== 5037
    ? asked
    : ADB_PORT;
}

/** The HOME of the bridge's adb processes (their keys), beside the config. */
export const adbHome = (home) => path.join(path.dirname(home.config), "adb");

// What adb never needs of the bridge's environment.
const withheld = ["SSH_AUTH_SOCK", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY"];

/**
 * The environment of every adb process of the bridge: `base` without inherited
 * ANDROID_* and ADB_* variables, with the bridge's own HOME and server port.
 */
export function adbEnvironment({ base = process.env, home, port }) {
  if (!Number.isInteger(port) || port === 5037) throw TypeError("A private adb port.");
  const env = {};
  for (const [name, value] of Object.entries(base))
    if (!/^(?:ANDROID_|ADB_)/.test(name) && !withheld.includes(name)) env[name] = value;
  return {
    ...env,
    HOME: home,
    ANDROID_USER_HOME: path.join(home, ".android"),
    ANDROID_ADB_SERVER_PORT: String(port),
  };
}

/** `run(file, args, { env, timeoutMs })` -> `{ code, stdout, stderr }`; never rejects. */
export function runFile(file, args, { env, timeoutMs = VERSION_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { env, timeout: timeoutMs, maxBuffer: 1 << 20 },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (Number.isInteger(error.code) ? error.code : -1) : 0,
          stdout: String(stdout),
          stderr: String(stderr),
        }),
    );
  });
}

/** The platform-tools version `adb version` names ("37.0.3"), or null. */
export const toolsVersion = (output) =>
  /^Version (\d+(?:\.\d+)+)/m.exec(output ?? "")?.[1] ?? null;

const executable = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

/** The system adb binaries to try, in order, without duplicates. */
export function systemCandidates(env) {
  const folders = [
    env.ANDROID_HOME && path.join(env.ANDROID_HOME, "platform-tools"),
    env.ANDROID_SDK_ROOT && path.join(env.ANDROID_SDK_ROOT, "platform-tools"),
    ...String(env.PATH ?? "").split(":"),
  ].filter((folder) => folder && path.isAbsolute(folder));
  return [...new Set(folders.map((folder) => path.join(folder, "adb")))].filter(
    executable,
  );
}

const sha256File = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

// Downloads the pinned `archive` to `file`: https on `hosts` only (redirects
// followed by hand), at most its size, then its SHA-256.
async function download(fetchImpl, archive, hosts, file, stop) {
  let target = archive.url;
  let response;
  const timeout = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
  for (let hop = 0; ; hop++) {
    const url = new URL(target);
    if (url.protocol !== "https:" || !hosts.includes(url.hostname))
      throw Object.assign(new Error("host"), { code: "ADB_DOWNLOAD_FAILED" });
    response = await fetchImpl(url.href, { redirect: "manual", signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (hop >= 5 || !location)
      throw Object.assign(new Error("redirect"), { code: "ADB_DOWNLOAD_FAILED" });
    target = new URL(location, url).href;
  }
  if (response.status !== 200 || !response.body)
    throw Object.assign(new Error("status"), { code: "ADB_DOWNLOAD_FAILED" });
  const out = fs.openSync(file, "wx", 0o600);
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > archive.size) break;
      fs.writeSync(out, chunk);
    }
  } finally {
    fs.closeSync(out);
  }
  if (size !== archive.size || (await sha256File(file)) !== archive.sha256)
    throw Object.assign(new Error("checksum"), { code: "ADB_DOWNLOAD_FAILED" });
}

/** Where the pinned platform-tools of `version` live in the bridge's cache. */
export const bundledFolder = (home, version) =>
  path.join(home.cache, `platform-tools-${version}`);

/**
 * Finds the adb the bridge runs, downloading the pinned one when that is allowed.
 * Resolves `{ adb, version, origin: "system" | "bundled", problem: null }` or
 * `{ adb: null, version: null, origin: null, problem }`.
 */
export async function adbTools({
  home,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  manifest = androidManifest,
  fetch: fetchImpl = globalThis.fetch,
  run = runFile,
  acceptTerms = false,
  log = () => {},
  signal,
  onDownload = () => {},
}) {
  const pinned = manifest.platformTools.version;
  const clean = adbEnvironment({ base: env, home: adbHome(home), port: adbPort(env) });
  const versionOf = async (file) =>
    toolsVersion((await run(file, ["version"], { env: clean })).stdout);
  const none = (problem) => ({ adb: null, version: null, origin: null, problem });
  let mismatch = false;
  for (const file of systemCandidates(env)) {
    const version = await versionOf(file);
    if (version === pinned)
      return { adb: file, version, origin: "system", problem: null };
    if (version) mismatch = true;
  }
  const folder = bundledFolder(home, pinned);
  const bundled = path.join(folder, "platform-tools", "adb");
  if (executable(bundled) && (await versionOf(bundled)) === pinned)
    return { adb: bundled, version: pinned, origin: "bundled", problem: null };
  const key = androidPlatform(platform, arch);
  const archive = key ? manifest.platformTools.archives[key] : null;
  if (!archive)
    return none(mismatch ? "ADB_VERSION_MISMATCH" : "ADB_PLATFORM_UNSUPPORTED");
  if (!acceptTerms) return none("ADB_TERMS_NOT_ACCEPTED");
  log(`Downloading Google's platform-tools ${pinned} for this bridge.`);
  onDownload();
  let work = null;
  try {
    fs.mkdirSync(home.cache, { recursive: true, mode: 0o700 });
    work = fs.mkdtempSync(path.join(home.cache, `.platform-tools-${pinned}-`));
    const zip = path.join(work, "archive.zip");
    await download(fetchImpl, archive, manifest.hosts, zip, signal);
    const unpacked = path.join(work, "unpacked");
    await extractZip(zip, unpacked, {
      top: archive.top,
      maxFiles: (archive.files ?? 1000) + 64,
      maxBytes: archive.expandedBytes ?? 2 ** 30,
    });
    fs.rmSync(folder, { recursive: true, force: true });
    fs.renameSync(unpacked, folder);
  } catch (error) {
    log(`Could not fetch the platform-tools (${error?.code || "error"}).`);
    return none("ADB_DOWNLOAD_FAILED");
  } finally {
    if (work) fs.rmSync(work, { recursive: true, force: true });
  }
  if ((await versionOf(bundled)) !== pinned) return none("ADB_DOWNLOAD_FAILED");
  return { adb: bundled, version: pinned, origin: "bundled", problem: null };
}

/**
 * The bridge's adb server on `port`, a child of this process. `start()` resolves
 * once it answers, or rejects with ADB_SERVER_FAILED; `stop()` ends it.
 * `onExit()` hears a server that ended by itself; `restartMs` later it is started
 * again (`start` is called by the owner of this object).
 */
export class AdbServer {
  constructor({
    adb,
    port,
    env,
    spawn = nodeSpawn,
    log = () => {},
    startMs = 10_000,
    ps = (pid) =>
      execFileSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" }),
  }) {
    Object.assign(this, { adb, port, env, spawn, log, startMs, ps });
    this.record = null;
    this.child = null;
    this.stopping = false;
    this.onExit = null;
  }

  async start() {
    if (this.child) return;
    this.stopping = false;
    fs.mkdirSync(this.env.HOME, { recursive: true, mode: 0o700 });
    // A server on the port is asked to end only when this home's record names it
    // (a bridge of this home that died left it); another home's server, or any
    // other program's, stays, and this bridge serves no phones (ADB_PORT_IN_USE).
    if ((await serverVersion(this.port)) !== null) {
      if (!this.#ours())
        throw Object.assign(new Error("adb port"), { code: "ADB_PORT_IN_USE" });
      await runFile(this.adb, ["-P", String(this.port), "kill-server"], {
        env: this.env,
      });
      for (
        let i = 0;
        i < 100 && (await serverVersion(this.port, { timeoutMs: 200 })) !== null;
        i++
      )
        await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const child = this.spawn(
      this.adb,
      ["-L", `tcp:localhost:${this.port}`, "server", "nodaemon"],
      { env: this.env, cwd: this.env.HOME, stdio: ["ignore", "ignore", "pipe"] },
    );
    let output = "";
    child.stderr?.on("data", (chunk) => {
      if (output.length < 4096) output += chunk;
    });
    let gone = false;
    child.once("error", () => (gone = true));
    child.once("exit", () => {
      gone = true;
      if (this.record?.pid === child.pid) this.#forget();
      if (this.child !== child) return;
      this.child = null;
      if (!this.stopping) {
        this.log(
          `The bridge's adb server ended (${output.trim().slice(0, 200) || "no output"}).`,
        );
        this.onExit?.();
      }
    });
    this.child = child;
    const end = Date.now() + this.startMs;
    while (!gone && Date.now() < end) {
      if ((await serverVersion(this.port, { timeoutMs: 500 })) !== null) {
        this.#record(child);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!gone) child.kill("SIGKILL");
    this.child = null;
    throw Object.assign(new Error("adb server"), { code: "ADB_SERVER_FAILED" });
  }

  get recordFile() {
    return path.join(this.env.HOME, "server.json");
  }

  // Notes the running server in this home: `{ pid, port }`.
  #record(child) {
    this.record = { pid: child.pid, port: this.port };
    try {
      fs.writeFileSync(this.recordFile, `${JSON.stringify(this.record)}\n`, {
        mode: 0o600,
      });
    } catch {}
  }

  #forget() {
    this.record = null;
    fs.rmSync(this.recordFile, { force: true });
  }

  // Whether the server on the port is the one this home's record names: that pid
  // lives and runs `adb … -L tcp:localhost:<port> server nodaemon`.
  #ours() {
    let stored;
    try {
      stored = JSON.parse(fs.readFileSync(this.recordFile, "utf8"));
    } catch {
      return false;
    }
    if (
      stored?.port !== this.port ||
      !Number.isSafeInteger(stored.pid) ||
      stored.pid <= 1
    )
      return false;
    try {
      const args = this.ps(stored.pid);
      return args.includes(`tcp:localhost:${this.port}`) && /\bnodaemon\b/.test(args);
    } catch {
      return false;
    }
  }

  /** Ends the server; resolves once it is gone (SIGKILL after 2 s). */
  stop() {
    this.stopping = true;
    const child = this.child;
    this.child = null;
    if (!child || child.exitCode !== null || child.signalCode !== null)
      return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }

  /** For the process's exit: the server is signalled at once. */
  stopNow() {
    this.stopping = true;
    try {
      this.child?.kill("SIGTERM");
    } catch {}
  }

  /** A connection to the server for `requests` (adb-wire.js adbOpen). */
  open(requests, options) {
    return adbOpen(this.port, requests, options);
  }
}
