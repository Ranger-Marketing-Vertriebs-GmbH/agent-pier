import {
  invalid,
  keyCommand,
  KEY_NAMES,
  longPressCommand,
  point,
  swipeCommand,
  tapCommand,
} from "./device-input.js";
import { MAX_OWNER_TEXT, typingRoute } from "./device-typing.js";

/*
 * What the owner sends to a device they took over (device-takeover.js), checked
 * and turned into one command of the device's shell with the same words as the
 * tools' (device-input.js: no host shell), into a text for the tools' own typing
 * (device-typing.js), or into one touch of a live gesture.
 *
 *   { type: "tap", x, y, longPress? }
 *   { type: "swipe", x1, y1, x2, y2, durationMs? }      50 to 5000 ms, default 300
 *   { type: "text", text }                               1 to 1000 characters
 *   { type: "key", key }                                 a name of OWNER_KEYS
 *   { type: "touch", action, x, y }                      "down", "move" or "up": a
 *                                                        finger on the video
 *
 * Coordinates are device pixels, whole numbers inside the screen the view shows.
 * A command with any other field, or of any other type, is refused
 * (DEVICE_INPUT_INVALID).
 */
export const OWNER_KEYS = KEY_NAMES;
export const OWNER_INPUT_TYPES = Object.freeze(["tap", "swipe", "text", "key"]);
export const TOUCH_ACTIONS = Object.freeze(["down", "move", "up"]);

const fields = {
  tap: ["x", "y", "longPress"],
  swipe: ["x1", "y1", "x2", "y2", "durationMs"],
  text: ["text"],
  key: ["key"],
  touch: ["action", "x", "y"],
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
 * The owner's `command` on a screen of `screen` (`{ width, height }` or null),
 * checked: `{ shell, timeoutMs }` for a tap, a swipe and a key (a key also as
 * `key`, its name), `{ text }` for a text, `{ touch: { action, x, y } }` for a
 * touch. Throws DEVICE_INPUT_INVALID (400) and DEVICE_TEXT_UNSUPPORTED (400).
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
  if (type === "text") {
    typingRoute(command.text, MAX_OWNER_TEXT);
    return { text: command.text };
  }
  if (type === "touch") {
    if (!TOUCH_ACTIONS.includes(command.action)) throw invalid("action");
    return { touch: { action: command.action, ...inside(command.x, command.y, screen) } };
  }
  return { shell: keyCommand(command.key, 1), timeoutMs: 10000, key: command.key };
}
