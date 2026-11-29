// The owner's pointer on the picture of a device (DeviceScreen.jsx), as pure rules:
// where a point of the picture is on the device, and which gesture a press was.
// While the screen is a picture stream, one command goes out per gesture, never one
// per move (device-owner-input.js on the server takes `tap`, `tap` with `longPress`
// and `swipe`). While it is video, the pointer is the finger on the device: it goes
// down, moves and lifts as it happens (`touch`).

/** A press that moves further than this many CSS pixels is a swipe. */
export const SWIPE_PX = 10;
/** A press held this long without moving is a long press. */
export const LONG_PRESS_MS = 500;
// The duration the server takes for a swipe.
const MIN_SWIPE_MS = 50;
const MAX_SWIPE_MS = 5000;

const whole = (value, size) => Math.min(size - 1, Math.max(0, Math.floor(value)));

/**
 * The device pixel under the client point (`clientX`, `clientY`): `box` is the
 * picture's bounding box on the page (CSS pixels, as getBoundingClientRect gives it,
 * so the page's zoom and the display's pixel ratio cancel out), `screen` the device's
 * size in its own pixels. A point outside the picture counts as its nearest edge.
 * Null while the picture or the screen has no size.
 */
export function devicePoint(box, screen, clientX, clientY) {
  if (!(box?.width > 0) || !(box?.height > 0)) return null;
  if (!Number.isInteger(screen?.width) || !Number.isInteger(screen?.height)) return null;
  if (screen.width < 1 || screen.height < 1) return null;
  return {
    x: whole(((clientX - box.left) / box.width) * screen.width, screen.width),
    y: whole(((clientY - box.top) / box.height) * screen.height, screen.height),
  };
}

/** Whether the pointer left the place it went down on (client points). */
export const moved = (start, point) =>
  Math.hypot(point.clientX - start.clientX, point.clientY - start.clientY) >= SWIPE_PX;

/**
 * The gesture of a press from `start` to `end`, each `{ clientX, clientY, at }` with
 * `at` in milliseconds: `"swipe"` once it moved, else `"longPress"` once it was held,
 * else `"tap"`.
 */
export function gestureOf(start, end) {
  if (moved(start, end)) return "swipe";
  return end.at - start.at >= LONG_PRESS_MS ? "longPress" : "tap";
}

/**
 * The input command of a press on the picture, or null when the picture has no size:
 * a tap or a long press at the point it went down on, or one swipe from there to
 * where it was lifted, as long as it took (within what the server accepts).
 */
export function gestureCommand(box, screen, start, end) {
  const from = devicePoint(box, screen, start.clientX, start.clientY);
  if (!from) return null;
  const gesture = gestureOf(start, end);
  if (gesture !== "swipe")
    return {
      type: "tap",
      ...from,
      ...(gesture === "longPress" ? { longPress: true } : {}),
    };
  const to = devicePoint(box, screen, end.clientX, end.clientY);
  return {
    type: "swipe",
    x1: from.x,
    y1: from.y,
    x2: to.x,
    y2: to.y,
    durationMs: Math.min(
      MAX_SWIPE_MS,
      Math.max(MIN_SWIPE_MS, Math.round(end.at - start.at)),
    ),
  };
}

/**
 * One touch of a live gesture at the client point: `action` is "down", "move" or
 * "up". Null while the picture or the screen has no size.
 */
export function touchCommand(box, screen, action, clientX, clientY) {
  const at = devicePoint(box, screen, clientX, clientY);
  return at && { type: "touch", action, ...at };
}

/** How many characters the text field sends at once (the server's bound). */
export const MAX_TYPED = 1000;

/**
 * `value` as the text field keeps it: at most `max` UTF-16 units, cut between
 * characters. A browser's own `maxLength` cuts a pasted text in the middle of a
 * surrogate pair (an emoji), and the half that stays is refused by the server.
 */
export function typedText(value, max = MAX_TYPED) {
  const cut = String(value ?? "").slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  // A high surrogate at the end has lost its other half.
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
