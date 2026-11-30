import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { appActions } from "./device-app-actions.js";
import { coordinate } from "./device-input.js";
import { DeviceOverview } from "./device-overview.js";
import { devicePaths } from "./device-paths.js";
import { refusal } from "./device-registry.js";
import { screenActions } from "./device-screen-actions.js";
import { DeviceTyping } from "./device-typing.js";
import { iosActions } from "./ios/ios-actions.js";

/*
 * What an agent or a coding session does with a device, as one set of actions that
 * is independent of how the caller reached AgentPier: the session tools
 * (device-mcp.js) call it today, the agent tools will. An action is a name, an
 * input object and a context:
 *
 *   run(action, input, { caller, canCreate, area, areaWritable, handBackNote,
 *                        scope, protectedRoots, signal })
 *
 * - `caller`: `{ kind: "session" | "agent", id, name }`. Who may use, reset or
 *   delete which device is the device service's rule (device-access.js); every
 *   action goes through it, so a device without a grant answers DEVICE_FORBIDDEN and
 *   one the owner holds DEVICE_HELD.
 * - `canCreate()`: whether the caller may create devices (DEVICE_CREATE_FORBIDDEN).
 * - `area()`: resolves the caller's own folder on the host, for files that travel
 *   to or from a device: `{ path, dev, ino }` as it was when the caller got the
 *   folder (`areaOf`, host-area.js), never a bare path; null when it has none.
 * - `areaWritable()`: false when AgentPier must not write into that folder for the
 *   caller: a sandboxed session, whose sandbox may give it the folder read-only
 *   (`pull` answers DEVICE_PULL_SANDBOXED then).
 * - `handBackNote()`: false for a caller that hears nothing when the owner hands a
 *   device back (an agent's run that is over by then); `request_takeover` then
 *   promises no message.
 * - `scope(device)`: narrows the caller's devices for this one call, for a caller
 *   whose runs differ in what they may use (an agent's delegated task,
 *   assistants/agent-device-origin.js). A device outside it answers
 *   DEVICE_FORBIDDEN and is not listed. It only ever narrows: the device service
 *   still decides for every device.
 * - `protectedRoots()`: the folders no host path may lie in or below, for a caller
 *   whose area is inside AgentPier's data folder (an agent's workspace); without
 *   it, the data folder itself.
 * - `callTimeoutMs`: an earlier deadline for the whole call than the actions' own,
 *   for a caller whose tool call must answer sooner (an agent's).
 * - `signal`: aborts the call when the caller is gone (DEVICE_ADB_CANCELLED); a
 *   call that still waits for its turn on the device then starts and runs nothing.
 *
 * The actions (ACTIONS) and their inputs are documented where they are defined:
 * device-screen-actions.js (list, create, start, stop, reset, delete, screenshot,
 * ui, tap, swipe, key, type, request_takeover) and device-app-actions.js (install, push, pull,
 * app_launch, app_stop, apps, open_url, logs, shell). On an iOS device an action
 * runs the handler of ios/ios-actions.js where there is one (`handlerFor`); the
 * lifecycle and request_takeover are shared.
 *
 * What every action keeps to:
 * - It talks to the device through `DeviceService#adb` only, which queues the calls
 *   of one device, starts a stopped device and waits for its boot; `type` beyond
 *   ASCII is one such call too (`DeviceService#call`, device-typing.js), and so
 *   is the read of the screen for `ui` (device-overview.js).
 * - No host shell is involved: adb gets an argument array, and what is meant for
 *   the device's shell is one checked or quoted string (device-input.js).
 * - Its result is bounded, and a refusal carries a stable code and at most a short
 *   `detail`; adb's own output is never thrown as it is.
 * - It ends after `callTimeoutMs` with DEVICE_CALL_TIMEOUT, before the tool call
 *   that carries it would time out; a boot that takes longer goes on, and the next
 *   call finds the device running.
 *
 * An overview without a `wait` of the caller's waits the short moment, and the
 * long one (`idle`) when the device's screen is likely still arriving: after
 * `open_url` and `app_launch`, and for the first overview of a run of the device
 * (`defaultWait`). That is known per device, not per caller.
 *
 * The numbering of a device's last UI overview is remembered per caller, so a tap
 * can name an element by its number. It is forgotten as soon as the device is no
 * longer running or is reset or removed: a number from before a restart is refused
 * with DEVICE_ELEMENT_STALE, and so is one without any overview.
 */
export const ACTION_LIMITS = Object.freeze({
  // A file to the device (an APK too), and a file from the device.
  pushBytes: 200 * 2 ** 20,
  pullBytes: 50 * 2 ** 20,
  screenshotBytes: 4 * 2 ** 20,
  // Output of a shell command and of the logs, and what a refusal quotes of adb.
  outputBytes: 65536,
  errorBytes: 16384,
  shellTimeoutMs: 30000,
  shellTimeoutMaxMs: 120000,
  logLines: 100,
  logLinesMax: 1000,
  apps: 500,
  overviews: 200,
});

const handlers = Object.freeze({ ...screenActions, ...appActions });
export const ACTIONS = Object.freeze(Object.keys(handlers));
// The same on every platform: they go through the device service, not the device.
const SHARED = new Set([
  "list",
  "create",
  "start",
  "stop",
  "reset",
  "delete",
  "request_takeover",
]);

// An action an iOS device has no handler for yet: it fails closed, after the
// caller's grant was checked, and never reaches adb.
const notOnIos = (action) =>
  async function (input, call) {
    call.device(input.device);
    throw refusal("DEVICE_NOT_SUPPORTED", 409, { action: `${action}-ios` });
  };

/**
 * The handler of `action` for a device of `platform` ("android" or "ios"): the
 * shared one for the lifecycle and request_takeover, and on iOS the one of `ios`
 * (ios/ios-actions.js), or one that refuses DEVICE_NOT_SUPPORTED (action
 * "<action>-ios") where it has none; null for no such action.
 */
export function handlerFor(action, platform, ios = iosActions) {
  if (!Object.hasOwn(handlers, action)) return null;
  if (platform !== "ios" || SHARED.has(action)) return handlers[action];
  return Object.hasOwn(ios, action) ? ios[action] : notOnIos(action);
}

export class DeviceActions {
  /**
   * `devices` is the DeviceService; `dataDir` AgentPier's data folder, which holds
   * the private copies of travelling files and is itself no part of any area;
   * `typing` types text on a device (device-typing.js); `screen` reads the nodes
   * of a device's screen (device-overview.js); `ios` the handlers for iOS devices
   * (ios/ios-actions.js; tests replace them).
   */
  constructor({
    devices,
    dataDir,
    callTimeoutMs = 140000,
    limits = ACTION_LIMITS,
    typing = new DeviceTyping({ devices }),
    screen = new DeviceOverview({ devices }),
    ios = iosActions,
  }) {
    Object.assign(this, { devices, dataDir, callTimeoutMs, limits, typing, screen, ios });
    this.transfers = path.join(devicePaths(dataDir).run, "transfers");
    // What an earlier process left of a transfer it did not finish. A folder that
    // cannot be changed fails the transfers (`staged`), not the server's start.
    try {
      fs.rmSync(this.transfers, { recursive: true, force: true });
    } catch (error) {
      console.error(
        `Android devices: the transfers folder could not be cleared (${error?.code || "unknown"}).`,
      );
    }
    // "<kind>:<caller id>:<device id>" -> the targets of that caller's last overview.
    this.overviews = new Map();
    // Device id -> whether its phone was locked a moment ago (phone-lock.js).
    this.locks = new Map();
    // The devices whose screen was read at rest since they started and since the
    // last action that loads a screen.
    this.rested = new Set();
    devices.onChanged(() => this.#expire());
    devices.onRemoved((id) => {
      this.#forget(id);
      this.rested.delete(id);
    });
  }
  #forget(deviceId) {
    for (const key of this.overviews.keys())
      if (key.endsWith(`:${deviceId}`)) this.overviews.delete(key);
  }
  // An overview is of the screen of one run of a device. Heard on every change of
  // the device view, so it reads what the service knows in memory and builds no view.
  #expire() {
    for (const id of new Set([
      ...[...this.overviews.keys()].map((key) => key.split(":")[2]),
      ...this.rested,
    ])) {
      const status = this.devices.status(id);
      if (status?.state !== "running" || status.operation) {
        this.#forget(id);
        this.rested.delete(id);
      }
    }
  }
  /** An action began to load a screen on device `deviceId` (a URL, an app). */
  loading(deviceId) {
    this.rested.delete(deviceId);
  }
  /**
   * How long an overview of device `deviceId` waits when its caller does not say
   * (a name of OVERVIEW_WAITS): "idle" for the first one of a run and after
   * `loading`, "short" otherwise.
   */
  defaultWait(deviceId) {
    return this.rested.has(deviceId) ? "short" : "idle";
  }
  /** The screen of device `deviceId` was read after the long wait. */
  rest(deviceId) {
    this.rested.add(deviceId);
    // The device may have stopped while its screen was read.
    this.#expire();
  }
  #key(caller, deviceId) {
    return `${caller.kind}:${caller.id}:${deviceId}`;
  }
  /** Remembers `targets` (`[{ n, x, y }]`) as `caller`'s overview of the device. */
  remember(caller, deviceId, targets) {
    const key = this.#key(caller, deviceId);
    this.overviews.delete(key);
    this.overviews.set(key, targets);
    while (this.overviews.size > this.limits.overviews)
      this.overviews.delete(this.overviews.keys().next().value);
    // The device may have stopped while its screen was read.
    this.#expire();
  }
  /** The point of element `n` of `caller`'s last overview. DEVICE_ELEMENT_STALE. */
  target(caller, deviceId, n) {
    const found = this.overviews
      .get(this.#key(caller, deviceId))
      ?.find((entry) => entry.n === n);
    // Only a point a caller could name itself (device-input.js) is ever tapped.
    if (!found || !coordinate(found.x) || !coordinate(found.y))
      throw refusal("DEVICE_ELEMENT_STALE");
    return { x: found.x, y: found.y };
  }
  /** The deadline of one call: the actions' own, or an earlier one a caller asks for. */
  deadline(asked) {
    return Number.isFinite(asked) && asked > 0
      ? Math.min(asked, this.callTimeoutMs)
      : this.callTimeoutMs;
  }
  /** The devices `caller` may use, within `scope` when the call has one. */
  devicesFor(caller, scope = null) {
    const mine = this.devices.devicesFor(caller);
    return scope ? mine.filter((device) => scope(device) === true) : mine;
  }
  /**
   * The device `reference` (its id or its name) among those `caller` may use.
   * Throws DEVICE_FORBIDDEN (403) for a device that exists without a grant, and
   * DEVICE_NOT_FOUND (404).
   */
  device(caller, reference, scope = null) {
    if (typeof reference !== "string" || !reference || reference.length > 100)
      throw refusal("DEVICE_NOT_FOUND", 404);
    const mine = this.devicesFor(caller, scope);
    const found =
      mine.find((device) => device.id === reference) ??
      mine.find((device) => device.name === reference);
    if (found) return found;
    // Throws DEVICE_NOT_FOUND for an id nobody has.
    this.devices.permission(caller, reference);
    throw refusal("DEVICE_FORBIDDEN", 403);
  }
  /**
   * Runs `work(folder)` with a new private folder for the copies of one transfer
   * and removes it afterwards, whatever happened. Throws
   * DEVICE_TRANSFER_UNAVAILABLE (with the file error's code as `detail`) when
   * AgentPier cannot create that folder in its data folder.
   */
  async staged(work) {
    const folder = path.join(this.transfers, randomBytes(12).toString("hex"));
    try {
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    } catch (error) {
      throw refusal("DEVICE_TRANSFER_UNAVAILABLE", 409, {
        detail: /^E[A-Z0-9]+$/.test(error?.code || "") ? error.code : "",
      });
    }
    try {
      return await work(folder);
    } finally {
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }

  /**
   * Runs `action` with `input` for the caller of `context` and resolves its result
   * (a plain object; `screenshot` answers `{ image: Buffer, mimeType, width,
   * height }`). Throws a refusal with a stable code and status.
   */
  // The handler of `action` for the device `input.device` names: resolved first, so
  // its platform chooses. A device the caller cannot reach is the shared handler's
  // to refuse, in its own order of checks.
  // Resolves `{ handler, kind }`, `kind` the device's ("simulator" names it in the
  // tools' sentences) or null.
  #handler(action, input, caller, scope) {
    const shared = handlerFor(action, "android", this.ios);
    if (!shared || typeof input?.device !== "string")
      return { handler: shared, kind: null };
    let device;
    try {
      device = this.device(caller, input.device, scope);
    } catch {
      return { handler: shared, kind: null };
    }
    // An iPhone (an iOS phone) is told apart from an Android phone in the sentences.
    const kind =
      device.platform === "ios" && device.kind === "phone" ? "iphone" : device.kind;
    return { handler: handlerFor(action, device.platform, this.ios), kind };
  }

  async run(action, input, context) {
    const caller = context?.caller;
    if (
      !Object.hasOwn(handlers, action) ||
      !["session", "agent"].includes(caller?.kind) ||
      !caller.id
    )
      throw refusal("DEVICE_FORBIDDEN", 403);
    const scope = typeof context.scope === "function" ? context.scope : null;
    const { handler, kind } = this.#handler(action, input, caller, scope);
    // A caller that is gone before its call began gets nothing done.
    if (context.signal?.aborted) throw refusal("DEVICE_ADB_CANCELLED");
    const controller = new AbortController();
    const abort = () => controller.abort();
    context.signal?.addEventListener("abort", abort, { once: true });
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(refusal("DEVICE_CALL_TIMEOUT"));
        abort();
      }, this.deadline(context.callTimeoutMs));
    });
    const { signal } = controller;
    const adb = (id, args, options = {}) =>
      this.devices.adb(id, args, { caller, signal, ...options });
    // A typed operation on an iOS device, under the rules of `adb` (the device's
    // queue, the hold, the call's signal); `start` and `use` are DeviceService#call's.
    const operation =
      (name) =>
      (id, op, args = {}, { start = true, use = true, ...options } = {}) =>
        this.devices.call(
          id,
          (transport) => {
            if (!transport[name]) throw refusal("DEVICE_NOT_SUPPORTED", 409, { action });
            return transport[name](op, args, options);
          },
          { caller, signal, start, use },
        );
    const call = {
      actions: this,
      devices: this.devices,
      limits: this.limits,
      // When this call ends at the latest (DEVICE_CALL_TIMEOUT), from its start.
      deadlineMs: this.deadline(context.callTimeoutMs),
      protectedRoots: context.protectedRoots ? context.protectedRoots() : [this.dataDir],
      devicesFor: () => this.devicesFor(caller, scope),
      caller,
      signal,
      canCreate: () => !!context.canCreate?.(),
      area: async () => (await context.area?.()) || null,
      areaWritable: () => context.areaWritable?.() !== false,
      handBackNote: () => context.handBackNote?.() !== false,
      device: (reference) => this.device(caller, reference, scope),
      adb,
      shell: (id, command, options) => adb(id, ["shell", command], options),
      ios: operation("ios"),
      iosStream: operation("iosStream"),
      type: (id, text) => this.typing.type(id, text, { caller, signal }),
      nodes: (id, wait) => this.screen.read(id, { caller, signal, wait }),
    };
    const work = Promise.resolve().then(() =>
      handler(input && typeof input === "object" ? input : {}, call),
    );
    // Its end after the deadline is nobody's to hear.
    work.catch(() => {});
    try {
      return await Promise.race([work, late]);
    } catch (error) {
      // A refusal on a simulator says "simulator" and "Mac" to its caller, one on an
      // iPhone "iPhone" (device-tool-messages.js), not an Android phone's words.
      if (
        (kind === "simulator" || kind === "iphone") &&
        error &&
        typeof error === "object" &&
        !error.deviceKind
      )
        error.deviceKind = kind;
      throw error;
    } finally {
      clearTimeout(timer);
      context.signal?.removeEventListener("abort", abort);
    }
  }
}
