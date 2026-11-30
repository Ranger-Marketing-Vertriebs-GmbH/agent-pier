import fs from "node:fs";
import path from "node:path";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { bridgeError } from "../../protocol/frames.js";
import { IPHONE_UDID } from "./devicectl.js";
import { UDID } from "./simulator-tracker.js";

/*
 * What AgentPier may ask of a bridge's simulators, checked on the bridge whatever
 * the server sent (ios-channels.js): typed values only, never a free simctl
 * argument, and files only inside one app's data container.
 *
 * A value of the wrong shape is DEVICE_BRIDGE_VERB_REFUSED. A container path that
 * leaves the container (`..`, a link anywhere on the way, anything outside after
 * realpath) is DEVICE_CONTAINER_PATH_INVALID.
 *
 * A log predicate is the server's grammar only (ios-input.js builds it):
 *
 *   term      subsystem == "<text>" | category == "<text>" | process == "<text>"
 *             | messageType == debug|info|default|error|fault
 *   group     term | ( term (AND|OR term)* )
 *   predicate group (AND|OR group)*
 *
 * `<text>` has no quote, backslash or control character and at most 200
 * characters; the predicate at most 2000.
 *
 * WebDriverAgent's runner (wda-runner.js) is the bridge's, not an app of the
 * simulator's: its bundle id, in any case, is no bundle id AgentPier may name
 * (launched without USE_IP it would listen on every interface), and no app may be
 * installed under it. The same holds for the runners the bridge builds for
 * iPhones, `dev.agentpier.wda.<team>` and below (IPHONE_RUNNER_PREFIX).
 *
 * An iPhone's files (iphone-ops.js) are named by a path inside its app's data
 * container that devicectl resolves on the phone (`checkDevicePath`): relative (a
 * leading `/` is the container's root), no `.` or `..` segment, no segment that
 * starts with `-` (devicectl would read it as an option), no control character, at
 * most 1024 bytes; DEVICE_CONTAINER_PATH_INVALID otherwise.
 */
const refused = () => bridgeError("DEVICE_BRIDGE_VERB_REFUSED");
const outside = () => bridgeError("DEVICE_CONTAINER_PATH_INVALID");

export const WDA_BUNDLE = iosManifest.wda.bundleId;
// The bundle ids of the runners the bridge builds for iPhones: this, the team id in
// lower case, then `.xctrunner` for the runner app.
export const IPHONE_RUNNER_PREFIX = "dev.agentpier.wda.";
export const BUNDLE_ID = new RegExp(
  String.raw`^(?!${WDA_BUNDLE.replaceAll(".", "\\.")}$)(?!${IPHONE_RUNNER_PREFIX.slice(0, -1).replaceAll(".", "\\.")}(?:\.|$))[A-Za-z0-9][A-Za-z0-9.-]{0,199}$`,
  "i",
);
const RUNTIME_ID = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[\w.-]{1,40}$/;
const DEVICE_TYPE_ID = /^com\.apple\.CoreSimulator\.SimDeviceType\.[\w.-]{1,100}$/;
const URL_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
// Schemes that are not an app's own and not the web: a file of the Mac, inline
// content, script.
const REFUSED_SCHEMES = new Set([
  "file",
  "data",
  "javascript",
  "about",
  "blob",
  "vbscript",
]);
const CONTROL = /[\u0000-\u001f\u007f]/;
export const MAX_URL = 2048;
export const MAX_PREDICATE = 2000;
const MAX_PATH_BYTES = 1024;
const LAST = /^([1-9]\d{0,4})([smhd])$/;
const SECONDS = { s: 1, m: 60, h: 3600, d: 86400 };
// `log show` reaches back a day at most.
const MAX_LAST_SECONDS = 86400;

const TEXT = String.raw`"[^"\\\u0000-\u001f\u007f]{0,200}"`;
const TERM = String.raw`(?:(?:subsystem|category|process) == ${TEXT}|messageType == (?:debug|info|default|error|fault))`;
const JOIN = String.raw` (?:AND|OR) `;
const GROUP = String.raw`(?:${TERM}|\(${TERM}(?:${JOIN}${TERM})*\))`;
const PREDICATE = new RegExp(String.raw`^${GROUP}(?:${JOIN}${GROUP})*$`);

/** Throws unless `udid` has a simulator's shape. */
export function checkUdid(udid) {
  if (typeof udid !== "string" || !UDID.test(udid)) throw refused();
  return udid;
}

/** Throws unless `udid` has an iPhone's shape (devicectl.js IPHONE_UDID). */
export function checkIphoneUdid(udid) {
  if (typeof udid !== "string" || !IPHONE_UDID.test(udid)) throw refused();
  return udid;
}

/**
 * The path inside an iPhone app's data container that `devicectl device copy`
 * takes, relative; throws DEVICE_CONTAINER_PATH_INVALID for anything else.
 */
export function checkDevicePath(devicePath) {
  const parts = partsOf(devicePath);
  if (parts.some((part) => part.startsWith("-"))) throw outside();
  return parts.join("/");
}

export function checkBundleId(bundleId) {
  if (typeof bundleId !== "string" || !BUNDLE_ID.test(bundleId)) throw refused();
  return bundleId;
}

/** `{ name, deviceType, runtime }` of `ios.create`. */
export function checkCreate({ name, deviceType, runtime }) {
  if (
    typeof name !== "string" ||
    !/^[A-Za-z0-9]/.test(name) ||
    name.length > 64 ||
    CONTROL.test(name) ||
    typeof deviceType !== "string" ||
    !DEVICE_TYPE_ID.test(deviceType) ||
    typeof runtime !== "string" ||
    !RUNTIME_ID.test(runtime)
  )
    throw refused();
  return { name, deviceType, runtime };
}

export function checkUrl(url) {
  const scheme = typeof url === "string" ? URL_SCHEME.exec(url)?.[1] : null;
  if (
    !scheme ||
    url.length > MAX_URL ||
    CONTROL.test(url) ||
    REFUSED_SCHEMES.has(scheme.toLowerCase())
  )
    throw refused();
  return url;
}

/** The predicate, or null for none; throws unless it is the server's grammar. */
export function checkPredicate(predicate) {
  if (predicate === undefined || predicate === null || predicate === "") return null;
  if (
    typeof predicate !== "string" ||
    predicate.length > MAX_PREDICATE ||
    !PREDICATE.test(predicate)
  )
    throw refused();
  return predicate;
}

/**
 * Which levels `log show` includes beside default, error and fault: "info" adds
 * `--info`, "debug" `--info --debug`. Never a free argument.
 */
export const LOG_LEVELS = Object.freeze({
  default: Object.freeze([]),
  info: Object.freeze(["--info"]),
  debug: Object.freeze(["--info", "--debug"]),
});
export function checkLevel(level = "default") {
  if (typeof level !== "string" || !Object.hasOwn(LOG_LEVELS, level)) throw refused();
  return level;
}

/** A `log show --last` span in seconds, minutes, hours or days, a day at most. */
export function checkLast(last = "15m") {
  const match = typeof last === "string" ? LAST.exec(last) : null;
  if (!match || Number(match[1]) * SECONDS[match[2]] > MAX_LAST_SECONDS) throw refused();
  return last;
}

// Pixel coordinates, durations and text of the UI requests (wda-ops.js).
const MAX_PIXEL = 100_000;
const MAX_SWIPE_MS = 10_000;
export const MAX_TEXT = 5000;
export const UI_KEYS = Object.freeze(["homescreen", "lock"]);

export function checkPoint(point) {
  const { x, y } = point && typeof point === "object" ? point : {};
  if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= MAX_PIXEL))
    throw refused();
  return { x, y };
}

/** The checked arguments of an `ios.ui.*` request other than its udid. */
export function checkUi(op, message) {
  switch (op) {
    case "ios.ui.tap":
      if (message.long !== undefined && typeof message.long !== "boolean")
        throw refused();
      return { ...checkPoint(message), long: message.long === true };
    case "ios.ui.swipe":
      if (!Number.isInteger(message.ms) || message.ms < 0 || message.ms > MAX_SWIPE_MS)
        throw refused();
      return {
        from: checkPoint(message.from),
        to: checkPoint(message.to),
        ms: message.ms,
      };
    case "ios.ui.type":
      if (
        typeof message.text !== "string" ||
        !message.text.length ||
        message.text.length > MAX_TEXT
      )
        throw refused();
      return { text: message.text };
    case "ios.ui.key":
      if (!UI_KEYS.includes(message.key)) throw refused();
      return { key: message.key };
    default:
      return {};
  }
}

/** A byte limit of at most `max`. */
export function checkMaxBytes(maxBytes, max) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > max) throw refused();
  return maxBytes;
}

/** The parts of a path inside a container; a leading `/` is the container's root. */
function partsOf(devicePath) {
  if (
    typeof devicePath !== "string" ||
    Buffer.byteLength(devicePath) > MAX_PATH_BYTES ||
    devicePath.includes("\0") ||
    CONTROL.test(devicePath) ||
    devicePath.endsWith("/")
  )
    throw outside();
  const parts = devicePath.split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === ".." || part === "."))
    throw outside();
  return parts;
}

const inside = (root, target) =>
  target === root || target.startsWith(`${root}${path.sep}`);

/**
 * Opens file `devicePath` inside folder `container`: for reading, or with `write`
 * for writing (made, or emptied once checked), its missing folders made. No step on
 * the way may be a link, the file is opened with O_NOFOLLOW and O_NONBLOCK (a FIFO
 * never blocks the bridge), and it must be a regular file with one link (a hard
 * link could name a file outside), the same file the path names after the open,
 * in a folder that still resolves inside. A file this call made and then refused
 * is removed again. `beforeOpen` is a test's hook between the walk and the open.
 * Resolves `{ fd, file, size }`. Throws DEVICE_CONTAINER_PATH_INVALID, or
 * DEVICE_FILE_NOT_FOUND for a file to read that is not there (or is not a file).
 */
export function openInContainer(
  container,
  devicePath,
  { write = false, beforeOpen } = {},
) {
  const parts = partsOf(devicePath);
  let root;
  try {
    root = fs.realpathSync(container);
  } catch {
    throw bridgeError("DEVICE_APP_NOT_INSTALLED");
  }
  let current = root;
  for (const part of parts.slice(0, -1)) {
    const next = path.join(current, part);
    let stat = null;
    try {
      stat = fs.lstatSync(next);
    } catch (error) {
      if (error?.code !== "ENOENT") throw outside();
    }
    if (stat?.isSymbolicLink()) throw outside();
    if (!stat) {
      if (!write) throw bridgeError("DEVICE_FILE_NOT_FOUND");
      fs.mkdirSync(next, { mode: 0o755 });
    } else if (!stat.isDirectory())
      throw write ? outside() : bridgeError("DEVICE_FILE_NOT_FOUND");
    current = next;
  }
  const file = path.join(current, parts.at(-1));
  beforeOpen?.();
  const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const missing = () =>
    bridgeError(write ? "DEVICE_CONTAINER_PATH_INVALID" : "DEVICE_FILE_NOT_FOUND");
  let fd;
  let made = false;
  const open = (flags) => fs.openSync(file, flags | O_NOFOLLOW | O_NONBLOCK, 0o644);
  try {
    if (!write) fd = open(O_RDONLY);
    else
      try {
        fd = open(O_WRONLY);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        fd = open(O_WRONLY | O_CREAT | O_EXCL);
        made = true;
      }
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "EISDIR") throw missing();
    // ELOOP (a link), ENXIO (a FIFO nobody reads), anything else.
    throw outside();
  }
  const refuse = (error) => {
    const stat = fs.fstatSync(fd);
    fs.closeSync(fd);
    if (made) {
      // Only the file this call made, if the path still names it.
      try {
        const now = fs.lstatSync(file);
        if (now.ino === stat.ino && now.dev === stat.dev) fs.unlinkSync(file);
      } catch {}
    }
    throw error;
  };
  const stat = fs.fstatSync(fd);
  if (!stat.isFile()) refuse(write ? outside() : bridgeError("DEVICE_FILE_NOT_FOUND"));
  if (stat.nlink !== 1) refuse(outside());
  // The path still names this file, in a folder that resolves inside.
  let named;
  let parent;
  try {
    named = fs.lstatSync(file);
    parent = fs.realpathSync(current);
  } catch {
    refuse(outside());
  }
  if (named.ino !== stat.ino || named.dev !== stat.dev || !inside(root, parent))
    refuse(outside());
  if (write) fs.ftruncateSync(fd, 0);
  return { fd, file, size: write ? 0 : stat.size };
}
