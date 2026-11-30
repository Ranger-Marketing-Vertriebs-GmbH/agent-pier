import { invalid, point, SCROLLS, scrollPoints, swipeCommand } from "../device-input.js";
import { refusal } from "../device-registry.js";
import { typedText, typingRoute } from "../device-typing.js";
import { overviewOf } from "../ui-overview.js";
import { iosAppActions } from "./ios-app-actions.js";
import { DRIVER_NOT_READY, iosKey, textParts } from "./ios-input.js";
import { IOS_WAITS, settle, sourceTree, wdaNodes } from "./ios-overview.js";
import { collect } from "./ios-stream.js";

/*
 * The actions of device-actions.js on an iOS device (a simulator of a paired Mac,
 * or an iPhone plugged into one: kind "phone"), where they differ from Android's:
 * `handlerFor` picks one of these for a device whose platform is "ios" and falls
 * back to the shared handler otherwise. The lifecycle (list, create, start, stop,
 * reset, delete) and request_takeover are the same on every platform and never
 * have one here (an iPhone's source refuses create, reset and delete). Every
 * action of Android has one here, so none refuses as "not available on iOS
 * simulators yet" (device-actions.js `notOnIos` stays the guard for an action
 * added later); the shell refuses for good, iOS has none.
 *
 * An iOS handler reaches the device through `call.ios(id, op, args, options)` and
 * `call.iosStream(id, op, args, options)`: typed operations of the bridge, on the
 * device's queue (DeviceService#call), never a free command line. Each request is
 * built from checked fields by name; nothing of a caller's input is spread into it.
 * Answers keep the shapes of the Android actions; where iOS differs:
 *
 *   screenshot  { device }                    a PNG; on a simulator a JPEG when the
 *                                             PNG is larger than the limit (a big
 *                                             iPad); an iPhone's WebDriverAgent has
 *                                             PNGs only
 *   ui          { device, wait? }             WebDriverAgent's tree as the same
 *                                             numbered elements (ios-overview.js)
 *   tap, swipe  as on Android, in screenshot pixels
 *   key         { device, key, count? }       a simulator: home, power (lock), enter,
 *                                             tab, delete; an iPhone: home,
 *                                             volume_up, volume_down, enter, tab,
 *                                             delete, never power (ios-input.js
 *                                             IPHONE_KEYS); the others
 *                                             DEVICE_KEY_NOT_SUPPORTED
 *   type        { device, text }              any text, typed as it is: { typed, via: "keys" }
 *   shell       { device, command }           refused: iOS has no shell (DEVICE_NOT_SUPPORTED,
 *                                             action "shell-ios"); nothing reaches the Mac
 *
 * Apps, files, URLs and logs are ios-app-actions.js's.
 *
 * While the Mac fetches WebDriverAgent the screen's actions (ui, tap, swipe, key,
 * type) answer DEVICE_SIMULATOR_DRIVER_NOT_READY; a screenshot is simctl's and works.
 * An iPhone has no screenshot without its WebDriverAgent (devicectl has none): there
 * every screen action answers DEVICE_IPHONE_DRIVER_NOT_READY while it is built or
 * started, DEVICE_IPHONE_SCREEN_NEEDS_USB for a phone on the network only, and
 * DEVICE_LOCKED while it is locked (XCTest cannot enter its passcode).
 */
/**
 * How text is typed on a simulator: in parts of `part` characters, each its own
 * request; WebDriverAgent takes about `msPerCharacter`, and `reserveMs` of a call
 * are kept for a boot or the runner's start.
 */
export const IOS_TYPING = Object.freeze({
  part: 400,
  msPerCharacter: 60,
  reserveMs: 30000,
});
/** The longest text one call of `deadlineMs` types on a simulator. */
export const iosTypingMax = (deadlineMs = 110000) =>
  Math.max(
    IOS_TYPING.part,
    Math.floor((deadlineMs - IOS_TYPING.reserveMs) / IOS_TYPING.msPerCharacter),
  );
// Refusals of a part that sent nothing to the device: a driver that is not ready,
// not ours or out of reach, a locked iPhone (refused before WebDriverAgent types),
// a simulator that does not run or is gone, a request refused.
const NOTHING_SENT = new Set([
  ...DRIVER_NOT_READY,
  "DEVICE_SIMULATOR_DRIVER_IN_USE",
  "DEVICE_IPHONE_DRIVER_IN_USE",
  "DEVICE_IPHONE_SCREEN_NEEDS_USB",
  "DEVICE_LOCKED",
  "DEVICE_NOT_RUNNING",
  "DEVICE_FORBIDDEN",
  "DEVICE_NOT_FOUND",
  "DEVICE_BRIDGE_VERB_REFUSED",
  "DEVICE_INPUT_INVALID",
]);
const GONE_BEFORE = new Set([
  "DEVICE_SIMULATOR_MISSING",
  "DEVICE_SIMULATOR_RUNTIME_MISSING",
  "DEVICE_BRIDGE_IOS_UNAVAILABLE",
  "DEVICE_BRIDGE_IPHONE_UNAVAILABLE",
  "DEVICE_IPHONE_NEEDS_SIGNING",
  "DEVICE_BRIDGE_UNPAIRED",
  "DEVICE_BRIDGE_OUTDATED",
]);
/** Whether a refusal of a typing request says that nothing of it was typed. */
export const untyped = (error) =>
  NOTHING_SENT.has(error?.code) ||
  (error?.code === "DEVICE_UNAVAILABLE" && GONE_BEFORE.has(error.reason));

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// WebDriverAgent's tree of a busy screen is a few hundred KB.
const SOURCE_BYTES = 16 * 2 ** 20;
const unavailable = (detail) => refusal("DEVICE_SCREEN_UNAVAILABLE", 409, { detail });

// Width and height of a JPEG, from its first start-of-frame marker; null without one.
function jpegSize(image) {
  if (image[0] !== 0xff || image[1] !== 0xd8) return null;
  for (let at = 2; at + 9 < image.length;) {
    if (image[at] !== 0xff) return null;
    const marker = image[at + 1];
    const length = image.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: image.readUInt16BE(at + 5), width: image.readUInt16BE(at + 7) };
    at += 2 + length;
  }
  return null;
}

async function picture(call, id, type) {
  const stream = await call.iosStream(id, "screenshot", { type });
  return collect(stream, call.limits.screenshotBytes);
}

// The screen's size in pixels and its scale (`ios.ui.screen`).
const screenOf = (call, id) => call.ios(id, "ui.screen", {});

export const iosActions = Object.freeze({
  async screenshot(input, call) {
    const { id, kind } = call.device(input.device);
    const shot = await picture(call, id, "png");
    const image = shot.buffer;
    if (!shot.truncated) {
      if (image.length < 24 || !image.subarray(0, 8).equals(png))
        throw unavailable("no PNG");
      return {
        image,
        mimeType: "image/png",
        width: image.readUInt32BE(16),
        height: image.readUInt32BE(20),
      };
    }
    // An iPhone's WebDriverAgent makes PNGs only.
    if (kind === "phone")
      throw unavailable(
        `the screenshot is larger than ${Math.round(call.limits.screenshotBytes / 2 ** 20)} MB; use device_ui`,
      );
    // Too large as a PNG: the same screen as a JPEG.
    const jpeg = await picture(call, id, "jpeg");
    const size = jpeg.truncated ? null : jpegSize(jpeg.buffer);
    if (!size) throw unavailable("the screenshot is too large");
    return { image: jpeg.buffer, mimeType: "image/jpeg", ...size };
  },

  async ui(input, call) {
    const { id } = call.device(input.device);
    if (input.wait !== undefined && !Object.hasOwn(IOS_WAITS, input.wait))
      throw invalid("wait");
    const wait = input.wait ?? call.actions.defaultWait(id);
    const screen = await screenOf(call, id);
    const read = async () => {
      const stream = await call.iosStream(id, "source", {});
      const { buffer, truncated } = await collect(stream, SOURCE_BYTES);
      if (truncated) throw unavailable("the element tree is too large");
      return wdaNodes(sourceTree(buffer), screen);
    };
    const found = await settle(read, wait);
    if (wait === "idle") call.actions.rest(id);
    const { targets, ...result } = overviewOf(found.nodes);
    call.actions.remember(call.caller, id, targets);
    return { ...result, ...(found.settled === false && { settled: false }) };
  },

  async tap(input, call) {
    const { id } = call.device(input.device);
    const byElement = input.element !== undefined;
    if (byElement === (input.x !== undefined || input.y !== undefined))
      throw invalid("element or x and y");
    if (byElement && !(Number.isInteger(input.element) && input.element > 0))
      throw invalid("element");
    const at = byElement
      ? call.actions.target(call.caller, id, input.element)
      : point(input.x, input.y);
    const long = input.longPress === true;
    // A locked simulator is unlocked by the bridge first (wda-client.js).
    await call.ios(id, "ui.tap", { x: at.x, y: at.y, long });
    return long ? { longPressed: at } : { tapped: at };
  },

  async swipe(input, call) {
    const { id } = call.device(input.device);
    const coordinates = ["x1", "y1", "x2", "y2"].map((name) => input[name]);
    const given = coordinates.filter((value) => value !== undefined).length;
    if ((input.scroll !== undefined) === given > 0 || (given && given < 4))
      throw invalid("scroll or x1, y1, x2 and y2");
    const ms = input.durationMs ?? 300;
    swipeCommand(point(0, 0), point(0, 0), ms);
    if (!given && !SCROLLS.includes(input.scroll)) throw invalid("scroll");
    const [from, to] = given
      ? [point(input.x1, input.y1), point(input.x2, input.y2)]
      : scrollPoints(input.scroll, await screenOf(call, id));
    await call.ios(id, "ui.swipe", {
      from: { x: from.x, y: from.y },
      to: { x: to.x, y: to.y },
      ms,
    });
    return { swiped: { from, to } };
  },

  async key(input, call) {
    const { id, kind } = call.device(input.device);
    const count = input.count ?? 1;
    // Refused before a stopped simulator is booted for it.
    const key = iosKey(input.key, count, kind);
    if (key.wda)
      for (let i = 0; i < count; i++) await call.ios(id, "ui.key", { key: key.wda });
    else await call.ios(id, "ui.type", { text: key.text.repeat(count) });
    return { pressed: input.key, count };
  },

  async type(input, call) {
    const { id } = call.device(input.device);
    // The text is checked before a stopped device is booted for it.
    try {
      typingRoute(input.text);
    } catch (error) {
      if (error?.code === "DEVICE_TEXT_UNSUPPORTED") error.platform = "ios";
      throw error;
    }
    const text = typedText(input.text);
    // WebDriverAgent types about 50 ms a character: a text that cannot be typed
    // within the call is refused whole rather than cut off (and typed twice on a
    // retry).
    const max = iosTypingMax(call.deadlineMs);
    if (text.length > max)
      throw refusal("DEVICE_TEXT_TOO_LONG", 400, { platform: "ios", maxCharacters: max });
    let typed = 0;
    const uncertain = () =>
      refusal("DEVICE_TEXT_UNCERTAIN", 409, {
        detail: `The first ${typed} of ${text.length} characters were typed for certain.`,
      });
    for (const part of textParts(text, IOS_TYPING.part)) {
      if (call.signal?.aborted)
        throw typed ? uncertain() : refusal("DEVICE_ADB_CANCELLED");
      try {
        await call.ios(id, "ui.type", { text: part });
      } catch (error) {
        // Refused before anything was sent: nothing was typed of this part.
        if (!typed && untyped(error)) throw error;
        throw uncertain();
      }
      typed += part.length;
    }
    return { typed, via: "keys" };
  },

  async shell(input, call) {
    // A device the caller may not use is refused as on Android.
    call.device(input.device);
    throw refusal("DEVICE_NOT_SUPPORTED", 409, { action: "shell-ios" });
  },

  ...iosAppActions,
});
