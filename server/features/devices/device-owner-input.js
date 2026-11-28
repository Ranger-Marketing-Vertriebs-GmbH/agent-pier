import {
  invalid,
  keyCommand,
  KEY_NAMES,
  longPressCommand,
  point,
  swipeCommand,
  tapCommand,
  typeCommand,
} from "./device-input.js";

/*
 * What the owner sends to a device they took over (device-takeover.js), checked
 * and turned into one command of the device's shell with the same words as the
 * tools' (device-input.js): no host shell, text as quoted words, printable ASCII
 * only (DEVICE_TEXT_UNSUPPORTED otherwise, AGENTPIER-510).
 *
 *   { type: "tap", x, y, longPress? }
 *   { type: "swipe", x1, y1, x2, y2, durationMs? }      50 to 5000 ms, default 300
 *   { type: "text", text }                               1 to 1000 characters
 *   { type: "key", key }                                 a name of OWNER_KEYS
 *
 * Coordinates are device pixels, whole numbers inside the screen the view shows.
 * A command with any other field, or of any other type, is refused
 * (DEVICE_INPUT_INVALID).
 */
export const OWNER_KEYS = KEY_NAMES;
export const OWNER_INPUT_TYPES = Object.freeze(["tap", "swipe", "text", "key"]);

const fields = {
  tap: ["x", "y", "longPress"],
  swipe: ["x1", "y1", "x2", "y2", "durationMs"],
  text: ["text"],
  key: ["key"],
};

// A point of the screen as the view last showed it; without a picture yet, any
// point a tool could name.
function inside(x, y, screen) {
  const at = point(x, y);
  if (screen && (at.x >= screen.width || at.y >= screen.height))
    throw invalid("coordinates");
  return at;
}

/**
 * The shell command of the owner's `command` on a screen of `screen` (`{ width,
 * height }` or null): `{ shell, timeoutMs }`. Throws DEVICE_INPUT_INVALID (400) and
 * DEVICE_TEXT_UNSUPPORTED (400).
 */
export function ownerInput(command, screen = null) {
  const type = command?.type;
  if (
    !command ||
    typeof command !== "object" ||
    Array.isArray(command) ||
    !Object.hasOwn(fields, type)
  )
    throw invalid("type");
  for (const name of Object.keys(command))
    if (name !== "type" && !fields[type].includes(name)) throw invalid(name);
  if (type === "tap") {
    if (![undefined, true, false].includes(command.longPress)) throw invalid("longPress");
    const at = inside(command.x, command.y, screen);
    return command.longPress
      ? { shell: longPressCommand(at), timeoutMs: 10000 }
      : { shell: tapCommand(at), timeoutMs: 10000 };
  }
  if (type === "swipe") {
    const from = inside(command.x1, command.y1, screen);
    const to = inside(command.x2, command.y2, screen);
    return {
      shell: swipeCommand(from, to, command.durationMs ?? 300),
      timeoutMs: 15000,
    };
  }
  if (type === "text") return { shell: typeCommand(command.text), timeoutMs: 30000 };
  return { shell: keyCommand(command.key, 1), timeoutMs: 10000 };
}
