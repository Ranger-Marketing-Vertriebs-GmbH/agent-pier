import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/*
 * Where the device bridge client keeps its files on a bridge computer, and the
 * files themselves.
 *
 * - config.json `{ url, token, bridgeId, name, autoUpdate?, acceptPlainHttp?,
 *   androidTerms?, simulatorApps?, iosTeam? }`: the pairing, and the owner's
 *   choices on this computer (`iosTeam`: the Apple team id for iPhones,
 *   ios/iphones.js). After an unpair it keeps `{ url, name,
 *   unpaired: true, ... }` without the token, so a later `pair` knows the address.
 * - state.json `{ online, since, bridgeId, hash, node, pid, problem? }`: written by
 *   the running bridge, read by `status` and `pair`. `problem` names why it cannot
 *   connect when it knows (LOCAL_NETWORK_BLOCKED, bridge-link.js).
 * - update.json: the self-update state the launcher reads (launcher.mjs).
 * - update-request.json `{ id, hash, now, force, result? }`: an `update` command's
 *   request to the running bridge, and its answer (update-command.js).
 *
 * Every file is written atomically with mode 0600 in a folder of mode 0700: the
 * config holds the token. `AGENTPIER_DEVICE_BRIDGE_HOME=<dir>` puts every path below
 * `<dir>` (tests, a second instance for measurements); the launcher and install.sh
 * follow the same rule.
 */
export const BRIDGE_COMMAND = "agentpier-device-bridge";
export const LAUNCH_AGENT_LABEL = "dev.agentpier.device-bridge";
export const SYSTEMD_UNIT = "agentpier-device-bridge.service";
export const BUNDLE_FILE = "agentpier-device-bridge.mjs";

/** The paths of the client on this computer. */
export function bridgeHome(env = process.env, { platform = process.platform } = {}) {
  const override = env.AGENTPIER_DEVICE_BRIDGE_HOME;
  if (override) {
    const dir = path.resolve(override);
    return {
      overridden: true,
      config: path.join(dir, "config.json"),
      state: path.join(dir, "state.json"),
      update: path.join(dir, "update.json"),
      updateRequest: path.join(dir, "update-request.json"),
      cache: path.join(dir, "cache"),
      install: path.join(dir, "install"),
      node: path.join(dir, "install", "node", "bin", "node"),
      bin: path.join(dir, "bin", BRIDGE_COMMAND),
      log: path.join(dir, "device-bridge.log"),
      launchAgent: path.join(dir, "LaunchAgents", `${LAUNCH_AGENT_LABEL}.plist`),
      systemdUnit: path.join(dir, "systemd", SYSTEMD_UNIT),
    };
  }
  const home = env.HOME;
  if (!home) throw Object.assign(new Error("HOME is not set"), { code: "HOME_MISSING" });
  const configDir = path.join(home, ".config", BRIDGE_COMMAND);
  return {
    overridden: false,
    config: path.join(configDir, "config.json"),
    state: path.join(configDir, "state.json"),
    update: path.join(configDir, "update.json"),
    updateRequest: path.join(configDir, "update-request.json"),
    cache: path.join(home, ".cache", BRIDGE_COMMAND),
    install: path.join(home, ".local", "share", BRIDGE_COMMAND),
    // The bridge's own Node (install.sh, bridge-node.js).
    node: path.join(home, ".local", "share", BRIDGE_COMMAND, "node", "bin", "node"),
    bin: path.join(home, ".local", "bin", BRIDGE_COMMAND),
    // On Linux the systemd journal keeps what the bridge writes.
    log:
      platform === "darwin"
        ? path.join(home, "Library", "Logs", `${BRIDGE_COMMAND}.log`)
        : null,
    launchAgent: path.join(
      home,
      "Library",
      "LaunchAgents",
      `${LAUNCH_AGENT_LABEL}.plist`,
    ),
    systemdUnit: path.join(home, ".config", "systemd", "user", SYSTEMD_UNIT),
  };
}

/** The JSON object in `file`, or null when it is missing or not an object. */
export function readJson(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Writes `value` to `file` atomically: a fresh temp file (O_CREAT|O_EXCL, 0600),
 * fsync, rename. The folder is made, or narrowed, to 0700. `rename` is replaceable
 * for tests; on any failure the temp file is removed and the old file stays.
 */
export function writeJson(file, value, { rename = fs.renameSync } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const temp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`,
  );
  const fd = fs.openSync(
    temp,
    fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
    0o600,
  );
  try {
    try {
      fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    rename(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}

export const readConfig = (home) => readJson(home.config);
export const writeConfig = (home, value, options) =>
  writeJson(home.config, value, options);

/** Whether process `pid` lives (and may be signalled by us). */
export function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/**
 * What the running bridge last wrote; `online` only while its process lives, and
 * its `problem` only then too.
 */
export function readState(home) {
  const state = readJson(home.state);
  if (!state || !alive(state.pid)) return { online: false };
  if (state.online !== true)
    return {
      online: false,
      ...(typeof state.problem === "string" && { problem: state.problem }),
    };
  return state;
}

export function writeState(home, value) {
  writeJson(home.state, { ...value, pid: process.pid });
}

/** Notes that this process's bridge ended, so no later start takes it for running. */
export function clearState(home) {
  writeJson(home.state, { online: false });
}

/** The pid of another live bridge process of this home, or null. */
export function runningCopy(home) {
  const pid = readJson(home.state)?.pid;
  return pid !== process.pid && alive(pid) ? pid : null;
}

/**
 * Keeps the macOS log (launchd's stdout and stderr) small: one over `limit` bytes
 * becomes `<log>.1` at a start. The run that rotates it still writes to the old file,
 * which launchd opened; the next start writes a fresh one.
 */
export function rotateLog(home, limit = 5 * 1024 * 1024) {
  if (!home.log) return;
  try {
    if (fs.statSync(home.log).size > limit) fs.renameSync(home.log, `${home.log}.1`);
  } catch {}
}

const fail = (code, message) => Object.assign(new Error(message), { code });
const loopback = (hostname) =>
  hostname === "localhost" ||
  hostname === "[::1]" ||
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);

/** Whether `url` (a URL) is plain http to another computer. */
export const plainHttpRemote = (url) =>
  url.protocol === "http:" && !loopback(url.hostname);

/**
 * The AgentPier address `text` as a URL of its origin. https is always accepted,
 * http on loopback too; http to another computer only with `acceptPlainHttp`, since
 * the token travels in every request (URL_NOT_SECURE). A path, query, fragment or
 * credentials are refused (URL_INVALID): AgentPier is served at an origin.
 */
export function checkUrl(text, { acceptPlainHttp = false } = {}) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw fail("URL_INVALID", "That is not a web address.");
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw fail("URL_INVALID", "AgentPier's address is http(s)://host[:port].");
  if (plainHttpRemote(url) && !acceptPlainHttp)
    throw fail("URL_NOT_SECURE", "Plain http to another computer needs consent.");
  return new URL(url.origin);
}

/** The WebSocket address of the bridge link at `url` (an origin). */
export function linkUrl(url) {
  const target = new URL("/bridge/connect", url);
  target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
  return target.href;
}
