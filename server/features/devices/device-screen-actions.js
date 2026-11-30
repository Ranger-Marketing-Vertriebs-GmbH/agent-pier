import {
  brief,
  commandFailed,
  invalid,
  keyCommand,
  longPressCommand,
  point,
  SCROLLS,
  scrollPoints,
  swipeCommand,
  tapCommand,
} from "./device-input.js";
import { refusal } from "./device-registry.js";
import { refuseWhenLocked } from "./phone-lock.js";
import { typingRoute } from "./device-typing.js";
import { OVERVIEW_WAITS } from "./overview-helper.js";
import { overviewOf } from "./ui-overview.js";
import { simulatorPlacement } from "./ios/simulator-placement.js";

/*
 * The actions of device-actions.js that list and manage devices and that look at
 * and operate a device's screen. Each is `(input, call) -> result`; `call` is the
 * one DeviceActions#run builds (the caller, its devices, adb on a device).
 *
 *   list        {}                              the caller's devices with their state
 *   create      { name, platform?, computer?, model?, runtime? }
 *                                               needs the caller's create permission;
 *                                               platform ios: a simulator on a paired
 *                                               Mac (ios/simulator-placement.js)
 *   start, stop { device }
 *   reset       { device }                      needs `manage` or the caller's own device
 *   delete      { device }                      the same
 *   screenshot  { device }                      { image: Buffer, mimeType, width, height }
 *   ui          { device, wait? }               the numbered overview (ui-overview.js);
 *                                               `wait`: none, short (default) or idle
 *   tap         { device, element | x, y, longPress? }
 *   swipe       { device, scroll | x1, y1, x2, y2, durationMs? }
 *   key         { device, key, count? }         a name of KEYS
 *   type        { device, text }                any text (device-typing.js): ASCII as
 *                                               keys, the rest through the clipboard
 *   request_takeover { device, reason? }        asks the owner to take the device over
 *
 * `device` is a device's id or its name.
 */
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// A device as its user sees it in a result.
// A phone (`kind: "phone"`) and a simulator (`kind: "simulator"`, platform ios) name
// the computer they are on and whether it is there now; `reason` says why not. A
// simulator says whether AgentPier created it (`owned`): only such a one can be
// reset or deleted.
const summary = (caller, device) => ({
  id: device.id,
  name: device.name,
  kind: device.kind ?? "emulator",
  platform: device.platform ?? "android",
  ...(device.place?.kind === "bridge" && {
    computer: device.place?.name ?? null,
    // Names one Mac where two have the same name (device_create's computer).
    computerId: device.place?.id ?? null,
    connected: device.presence?.online === true,
    ...(device.presence?.online === false &&
      device.presence.reason && { reason: device.presence.reason }),
  }),
  ...(device.kind === "simulator" && { owned: device.owned === true }),
  state: device.state,
  // Created by this caller: it may reset and delete it without a grant.
  own: device.creator.kind === caller.kind && device.creator.id === caller.id,
  manage: !!device.manage,
  held: device.held,
  ...(device.operation && { operation: device.operation }),
  ...(device.failure && { failure: device.failure.code }),
});
// The device after an action. The caller may have lost it while the action ran (a
// grant taken away, a device deleted): DEVICE_FORBIDDEN or DEVICE_NOT_FOUND then.
const mine = (call, id) => summary(call.caller, call.device(id));
// A shell command of ours that must succeed.
async function command(call, id, text, options) {
  const answer = await call.shell(id, text, options);
  if (answer.code !== 0) throw commandFailed(answer);
  return answer;
}
const unavailable = (answer) =>
  refusal("DEVICE_SCREEN_UNAVAILABLE", 409, {
    detail: brief(typeof answer?.stdout === "string" ? answer.stdout : answer?.stderr),
  });

/** The size of the device's screen as the window manager has it now. */
async function screenSize(call, id) {
  const { stdout } = await command(call, id, "wm size");
  // An override, when there is one, is the size apps see; it is printed last.
  const sizes = [...stdout.matchAll(/size: (\d+)x(\d+)/g)];
  if (!sizes.length) throw commandFailed({ stdout });
  const [, width, height] = sizes.at(-1);
  return { width: Number(width), height: Number(height) };
}

/** The link a chat shows as the button that opens device `id` for the owner to take over. */
export const takeoverLink = (id) => `agentpier:device-takeover/${id}`;

export const screenActions = {
  async list(_input, call) {
    return {
      devices: call.devicesFor().map((device) => summary(call.caller, device)),
      canCreate: call.canCreate(),
    };
  },
  async create(input, call) {
    const allowed = () => {
      if (!call.canCreate()) throw refusal("DEVICE_CREATE_FORBIDDEN", 403);
    };
    allowed();
    const ios = input.platform === "ios";
    // A computer, model and runtime are a simulator's only.
    if (
      !ios &&
      ["computer", "model", "runtime"].some((field) => input[field] !== undefined)
    )
      throw invalid("platform");
    const options = ios
      ? simulatorPlacement(call.devices.sources?.simulator, {
          computer: input.computer,
          model: input.model,
          runtime: input.runtime,
        })
      : undefined;
    const { kind, id, name } = call.caller;
    const created = await call.devices.create({
      ...(ios && { source: "simulator", options }),
      name: input.name,
      creator: { kind, id, name: typeof name === "string" ? name : "" },
      // The create may have waited: its caller's run and its permission are asked
      // again at its turn, as for a call on a device.
      admit: () => {
        // A caller that is gone, or whose call ended at its deadline, creates nothing.
        if (call.signal?.aborted) throw refusal("DEVICE_ADB_CANCELLED");
        call.caller.admit?.();
        allowed();
      },
    });
    return { device: mine(call, created.id) };
  },
  async start(input, call) {
    const { id } = call.device(input.device);
    await call.devices.startDevice(id, { caller: call.caller });
    return { device: mine(call, id) };
  },
  async stop(input, call) {
    const { id } = call.device(input.device);
    await call.devices.stopDevice(id, { caller: call.caller });
    return { device: mine(call, id) };
  },
  async reset(input, call) {
    const { id } = call.device(input.device);
    await call.devices.reset(id, { caller: call.caller });
    return { device: mine(call, id) };
  },
  async delete(input, call) {
    const { id, name } = call.device(input.device);
    await call.devices.remove(id, { caller: call.caller });
    return { deleted: { id, name } };
  },

  async screenshot(input, call) {
    const { id } = call.device(input.device);
    const answer = await call.adb(id, ["exec-out", "screencap", "-p"], {
      encoding: "buffer",
      maxBytes: call.limits.screenshotBytes,
      timeoutMs: 20000,
    });
    const image = answer.stdout;
    if (
      answer.code !== 0 ||
      answer.truncated ||
      image.length < 24 ||
      !image.subarray(0, 8).equals(png)
    )
      throw unavailable({ stderr: answer.stderr });
    // The IHDR chunk comes first: width and height at bytes 16 and 20.
    return {
      image,
      mimeType: "image/png",
      width: image.readUInt32BE(16),
      height: image.readUInt32BE(20),
    };
  },
  async ui(input, call) {
    const { id } = call.device(input.device);
    // Checked before a stopped device is booted for it.
    if (input.wait !== undefined && !Object.hasOwn(OVERVIEW_WAITS, input.wait))
      throw invalid("wait");
    // Without a word of the caller's: the short moment, or the long one while the
    // screen is likely still arriving (DeviceActions#defaultWait).
    const wait = input.wait ?? call.actions.defaultWait(id);
    const read = await call.nodes(id, wait);
    if (wait === "idle") call.actions.rest(id);
    const { targets, ...result } = overviewOf(read.nodes);
    call.actions.remember(call.caller, id, targets);
    // Only said when the screen was still changing as the wait ended.
    return { ...result, ...(read.settled === false && { settled: false }) };
  },
  async tap(input, call) {
    const device = call.device(input.device);
    const { id } = device;
    const byElement = input.element !== undefined;
    if (byElement === (input.x !== undefined || input.y !== undefined))
      throw invalid("element or x and y");
    if (byElement && !(Number.isInteger(input.element) && input.element > 0))
      throw invalid("element");
    // A number is looked up before anything starts: without a current overview the
    // device is not booted for it.
    const at = byElement
      ? call.actions.target(call.caller, id, input.element)
      : point(input.x, input.y);
    // A locked phone gets nothing: the tap would land on its lock screen.
    await refuseWhenLocked(call, device);
    await command(call, id, input.longPress ? longPressCommand(at) : tapCommand(at));
    return { ...(input.longPress ? { longPressed: at } : { tapped: at }) };
  },
  async swipe(input, call) {
    const device = call.device(input.device);
    const { id } = device;
    const coordinates = ["x1", "y1", "x2", "y2"].map((name) => input[name]);
    const given = coordinates.filter((value) => value !== undefined).length;
    if ((input.scroll !== undefined) === given > 0 || (given && given < 4))
      throw invalid("scroll or x1, y1, x2 and y2");
    const ms = input.durationMs ?? 300;
    // Everything is checked before the device is asked for its size.
    swipeCommand(point(0, 0), point(0, 0), ms);
    if (!given && !SCROLLS.includes(input.scroll)) throw invalid("scroll");
    const [from, to] = given
      ? [point(input.x1, input.y1), point(input.x2, input.y2)]
      : scrollPoints(input.scroll, await screenSize(call, id));
    await refuseWhenLocked(call, device, { swipe: true });
    await command(call, id, swipeCommand(from, to, ms), { timeoutMs: 15000 });
    return { swiped: { from, to } };
  },
  async key(input, call) {
    const { id } = call.device(input.device);
    const count = input.count ?? 1;
    await command(call, id, keyCommand(input.key, count), { timeoutMs: 30000 });
    return { pressed: input.key, count };
  },
  async type(input, call) {
    const device = call.device(input.device);
    // The text is checked before a stopped device is booted for it.
    typingRoute(input.text);
    await refuseWhenLocked(call, device);
    return call.type(device.id, input.text);
  },
  // Nothing happens on the device: the request shows in the owner's views until
  // they take the device over, and the caller hears of the hand-back
  // (device-hand-back.js) unless its run is over by then (`handBackNote`). While
  // the owner holds the device already, the caller is noted as waiting for it.
  async request_takeover(input, call) {
    const { id, name } = call.device(input.device);
    const { held } = call.devices.requestTakeover(id, call.caller, {
      reason: input.reason,
    });
    const link = takeoverLink(id);
    return {
      requested: true,
      held,
      device: { id, name },
      link,
      markdown: `[Take over the device](${link})`,
      note: call.handBackNote()
        ? "The owner sees this request in AgentPier. Say in your reply what they should do on the device, then wait: until the owner has taken the device over and handed it back, do not use it. A message tells you when it is yours again."
        : "The owner sees this request in AgentPier. This run gets no message when the device is yours again: do not wait for it and do not use the device. Say in your result what the owner should do on the device, and finish without it.",
    };
  },
};
