import { iosManifest } from "../ios-manifest.js";
import { invalid, KEYS, logPriority, logTag, MAX_KEY_COUNT } from "../device-input.js";
import { refusal } from "../device-registry.js";

/*
 * What a tool call may hand to an iOS Simulator or an iPhone, checked on the server
 * before anything reaches the bridge (which checks it again:
 * client/ios/ios-guards.js). Nothing here runs anything: the bridge takes typed
 * values only.
 */
const control = /[\u0000-\u001f\u007f]/;
const WDA_BUNDLE = iosManifest.wda.bundleId.toLowerCase();

/**
 * How `device_key` presses a key on an iOS Simulator: a WebDriverAgent button, a
 * character typed into the focused field, or null where the simulator has no such
 * key (XCTest gives no back, app switcher, menu, volume or D-pad).
 */
export const IOS_KEYS = Object.freeze(
  Object.fromEntries(
    Object.keys(KEYS).map((name) => [
      name,
      {
        home: { wda: "homescreen" },
        power: { wda: "lock" },
        enter: { text: "\n" },
        tab: { text: "\t" },
        delete: { text: "\b" },
      }[name] ?? null,
    ]),
  ),
);
/**
 * The same on a real iPhone: it has volume buttons (`/wda/pressButton`), and its
 * side button (power) is never pressed: a passcode iPhone that AgentPier locked
 * could not be unlocked again, the passcode being the owner's alone.
 */
export const IPHONE_KEYS = Object.freeze(
  Object.fromEntries(
    Object.keys(KEYS).map((name) => [
      name,
      {
        home: { wda: "homescreen" },
        volume_up: { wda: "volumeUp" },
        volume_down: { wda: "volumeDown" },
        enter: { text: "\n" },
        tab: { text: "\t" },
        delete: { text: "\b" },
      }[name] ?? null,
    ]),
  ),
);
/** The keys of a device of `kind`: "phone" (an iPhone) or a simulator's. */
export const iosKeys = (kind) => (kind === "phone" ? IPHONE_KEYS : IOS_KEYS);

/**
 * The refusals of a bridge that say its UI driver is not ready yet, on a simulator
 * or an iPhone (wda-runner.js, iphone-runner.js).
 */
export const DRIVER_NOT_READY = Object.freeze(
  new Set(["DEVICE_SIMULATOR_DRIVER_NOT_READY", "DEVICE_IPHONE_DRIVER_NOT_READY"]),
);

/**
 * The way key `name` is pressed `count` times on a device of `kind` ("phone": an
 * iPhone). Throws DEVICE_KEY_NOT_SUPPORTED: on an iPhone with `deviceKind:
 * "iphone"`, and for power `reason: "iphone-lock"`.
 */
export function iosKey(name, count = 1, kind = "simulator") {
  const keys = iosKeys(kind);
  if (!Object.hasOwn(keys, name)) throw invalid("key");
  if (!Number.isInteger(count) || count < 1 || count > MAX_KEY_COUNT)
    throw invalid("count");
  const key = keys[name];
  if (key) return key;
  if (kind !== "phone")
    throw refusal("DEVICE_KEY_NOT_SUPPORTED", 409, { key: name, platform: "ios" });
  throw refusal("DEVICE_KEY_NOT_SUPPORTED", 409, {
    key: name,
    platform: "ios",
    deviceKind: "iphone",
    ...(name === "power" && { reason: "iphone-lock" }),
  });
}

/** An app's bundle id (`com.example.app`); never WebDriverAgent's own. */
export function bundleId(value, name = "package") {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/.test(value) ||
    value.toLowerCase() === WDA_BUNDLE
  )
    throw invalid(name);
  return value;
}

/**
 * A file inside an app's data container: relative to it, a leading `/` being the
 * container's root (`Documents/a.txt`, `/Library/Caches/x`). No `.` or `..`, no
 * control characters, not a folder. Resolves the path without its leading slashes.
 */
export function containerPath(value) {
  if (
    typeof value !== "string" ||
    !value ||
    Buffer.byteLength(value) > 1024 ||
    control.test(value) ||
    value.endsWith("/")
  )
    throw invalid("devicePath");
  const parts = value.split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === ".."))
    throw invalid("devicePath");
  return parts.join("/");
}

// Schemes the bridge refuses (ios-guards.js): a file of the Mac, inline content, script.
const REFUSED_SCHEMES = new Set([
  "file",
  "data",
  "javascript",
  "about",
  "blob",
  "vbscript",
]);
/** A URL the simulator may open: http(s) or an app's own scheme. */
export function iosUrl(value) {
  const scheme =
    typeof value === "string" ? /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(value) : null;
  if (!scheme || REFUSED_SCHEMES.has(scheme[1].toLowerCase())) throw invalid("url");
  return value;
}

// `log show`'s message types from a logcat priority up. iOS has no warning: W is
// error and up, as E is.
const FROM = {
  V: null,
  D: null,
  I: ["info", "default", "error", "fault"],
  W: ["error", "fault"],
  E: ["error", "fault"],
  F: ["fault"],
};
// A value inside a predicate's quotes (the bridge's grammar: no quote, backslash or
// control character, 200 characters at most).
const quotable = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 200 &&
  !/["\\\u0000-\u001f\u007f]/.test(value);
const group = (terms) => (terms.length > 1 ? `(${terms.join(" OR ")})` : terms[0]);

/**
 * The predicate of `log show` for a logcat-style filter, in the bridge's grammar
 * only (ios-guards.js): `tag` is a subsystem or a category, `priority` a name of
 * LOG_PRIORITIES from which level up, `process` an app's executable and
 * `subsystem` an app's bundle id (for an app whose executable is not known). Null
 * without a filter.
 */
export function logPredicate({ tag, priority, process, subsystem } = {}) {
  const groups = [];
  for (const [field, value] of [
    ["process", process],
    ["subsystem", subsystem],
  ]) {
    if (value === undefined || value === null) continue;
    if (!quotable(value)) throw invalid("package");
    groups.push(`${field} == "${value}"`);
  }
  if (tag !== undefined && tag !== null) {
    const name = logTag(tag);
    groups.push(group([`subsystem == "${name}"`, `category == "${name}"`]));
  }
  if (priority !== undefined && priority !== null) {
    const types = FROM[logPriority(priority)];
    if (types) groups.push(group(types.map((type) => `messageType == ${type}`)));
  }
  return groups.length ? groups.join(" AND ") : null;
}

/**
 * `text` in parts of at most `size` UTF-16 units for `ios.ui.type` (the bridge
 * takes 5,000 at most), never inside a surrogate pair.
 */
export function textParts(text, size = 5000) {
  const parts = [];
  let part = "";
  for (const character of text) {
    if (part.length + character.length > size) {
      parts.push(part);
      part = "";
    }
    part += character;
  }
  if (part) parts.push(part);
  return parts;
}
