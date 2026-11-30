import {
  callerKey,
  DeviceAccess,
  manageable,
  ownerHold,
  remember,
} from "./device-access.js";
import { deviceView, newRuntime, slots } from "./device-runtime.js";
import { readDeviceSettings, writeDeviceSettings } from "./device-settings.js";
import { assertSource } from "./device-source.js";
import { DeviceStore } from "./device-store.js";
import { deviceTransport } from "./device-transport.js";

/*
 * The devices as AgentPier knows them at one moment: their records
 * (device-store.js), what is known about each in memory (device-runtime.js), the two
 * limits, the view of it all, who may use or manage a device (device-access.js),
 * the owner's hold, the viewers, and the listeners that hear of changes.
 *
 * Devices are named and assigned by the owner, and agents and sessions may create
 * their own (AGENTPIER-508). One automatic device per agent or session was not built
 * (gigabytes of disk each and quickly a lot of memory), nor a throwaway device per
 * task (every login lost each time; creating and deleting covers the fresh device).
 * A device whose creator is gone stays, because it may hold work. Several callers
 * may have one device; their calls run one after another, without a lease between
 * them.
 *
 * Nothing here starts, stops or changes a device: that is the lifecycle in
 * device-service.js, whose class extends this one and is what the rest of AgentPier
 * uses. The methods without a caller outside (`runtimeOf`, `sourceOf`, `counted`,
 * `signal`, `audited`, `live`, `measure`, `running`, `forget`) are there for it.
 *
 * What a source reports by itself is noted here: a device that ended while it ran
 * (`onExit`), and whether a device it does not start (a phone of a bridge) is there
 * (`onPresence`). Only devices of a source with `counted: true` (AgentPier's own
 * emulators) take part in the limits, the idle stop, the SDK's in-use checks and the
 * removal of every device; a phone runs while it is there and is stopped, with the
 * reason in `presence`, while it is not. A simulator of a Mac (a source with
 * `managed: true` and `counted: false`) is there or not as a phone is, and its
 * presence also says whether it is booted (`state`).
 */
/** A refusal with a stable `code`, an HTTP `status` and further fields. */
export const refusal = (code, status = 409, extra = {}) =>
  Object.assign(Error(code), { code, status, ...extra });
// A listener's failure (the topic, the audit log, another feature) is not the device's.
function quiet(call) {
  try {
    call();
  } catch (error) {
    console.error(`Android devices: a listener failed (${error?.code || "unknown"}).`);
  }
}

export class DeviceRegistry {
  /**
   * - `sdk`: the AndroidSdk (`available()`, `manifest`); `sources`: `{ emulator }`.
   * - `changed()`: the view changed (the live topic is signalled).
   * - `audit({ action, device: { id, name }, caller })` hears `device.created`,
   *   `device.reset`, `device.deleted` and `device.forgotten` (a phone).
   * - `creatorExists(creator)`: whether a device's agent or session still exists.
   * - `timers` and `store` are replaced in tests.
   */
  constructor({
    dataDir,
    sdk,
    sources,
    now = Date.now,
    changed = () => {},
    audit,
    creatorExists = () => true,
    timers = { setTimeout, clearTimeout },
    store = new DeviceStore({ dataDir, now }),
    requestMs = 1800000,
  }) {
    // How long a takeover an agent or a session asked for stays in the view when
    // the owner does nothing about it.
    this.requestMs = requestMs;
    Object.assign(this, { dataDir, sdk, now, changed, audit, creatorExists, timers });
    this.store = store;
    this.sources = {};
    for (const [name, source] of Object.entries(sources)) {
      this.sources[name] = assertSource(source);
      source.onExit = (id) => this.#exited(id);
      source.onPresence = (id, presence) => this.#present(id, presence);
    }
    const { maxDevices, maxRunning } = readDeviceSettings(dataDir);
    this.limits = { maxDevices, maxRunning };
    // id -> what is known about a device in memory.
    this.runtimes = new Map();
    this.access = new DeviceAccess();
    this.removed = new Set();
    this.watchers = new Set();
  }
  /** What is known in memory about the device of `record` (device-runtime.js). */
  runtimeOf(record) {
    let runtime = this.runtimes.get(record.id);
    if (!runtime) this.runtimes.set(record.id, (runtime = newRuntime(record)));
    return runtime;
  }
  /** The source of the device of `record`. Throws DEVICE_UNAVAILABLE (DEVICE_SOURCE). */
  sourceOf(record) {
    const source = this.sources[record.source];
    if (!source) throw refusal("DEVICE_UNAVAILABLE", 409, { reason: "DEVICE_SOURCE" });
    return source;
  }
  /** Whether the device of `record` takes part in the limits (an emulator). */
  counted(record) {
    return this.sources[record.source]?.counted === true;
  }
  /** Whether the source of the device of `record` creates, starts and stops it. */
  managed(record) {
    return this.sources[record.source]?.managed === true;
  }
  /**
   * Whether a grant may let anyone reset and delete device `id` (device-access.js
   * `manageable`): not a phone, not a simulator AgentPier found. True for an id
   * without a record: a grant of it manages nothing.
   */
  manageable(id) {
    const record = this.store.list().find((device) => device.id === id);
    return !record || manageable(record);
  }
  /** "android" or "ios": the platform of device `id`. Throws DEVICE_NOT_FOUND (404). */
  platformOf(id) {
    return this.store.get(id).platform ?? "android";
  }
  /** Whether device `id` is a phone (of a bridge). */
  isPhone(id) {
    return this.store
      .list()
      .some((record) => record.id === id && record.kind === "phone");
  }
  /** Null or a reason code: why the device of `record` cannot run now (its source's). */
  availabilityOf(record) {
    return this.sourceOf(record).availability(record);
  }
  #exited(id) {
    const runtime = this.runtimes.get(id);
    if (runtime?.state !== "running") return;
    runtime.state = "failed";
    runtime.failure = { code: "DEVICE_EXITED", at: this.now() };
    this.signal();
  }
  // A device that is not started is there or not: it runs while it is there. When it
  // goes, the owner's hold ends ("offline") and the call that runs on it fails at
  // once; the calls that wait find it unavailable at their turn. A simulator's
  // presence also carries `state`: booted or not, whoever booted it. One that is
  // shut down under a call ends that call with DEVICE_NOT_RUNNING. A change made
  // outside AgentPier (seen while its Mac is there; a Mac that was offline is
  // compared with what it said before) counts as use and makes the simulator no
  // longer one AgentPier booted (`booted`: the idle stop leaves it alone). The
  // first word since AgentPier started takes a running simulator AgentPier
  // created as its own boot. While AgentPier boots or
  // stops it itself, or resets or deletes it, the lifecycle sets its state; what
  // presence said meanwhile is kept (`missed`) for when that operation fails.
  #present(id, { online, reason = null, state } = {}) {
    let record;
    try {
      record = this.store.get(id);
    } catch {
      return;
    }
    const runtime = this.runtimeOf(record);
    const prior = runtime.state;
    runtime.presence = { online: !!online, reason: online ? null : reason };
    const next = online && state !== "stopped" ? "running" : "stopped";
    const managed = this.managed(record);
    const own =
      managed && !!(runtime.boot || runtime.operation || runtime.state === "stopping");
    if (managed) runtime.missed = own && online ? next : null;
    if (!online || !own) {
      const was = runtime.state;
      runtime.state = next;
      runtime.failure = null;
      if (managed && online) {
        // Compared with what the Mac said last while it was there: a link that
        // dropped and came back is no change made outside AgentPier.
        const before = runtime.away ?? was;
        if (!runtime.seen) {
          // The first word since this process started: a simulator AgentPier
          // created that runs is taken as booted by AgentPier.
          runtime.booted = record.owned === true && next === "running";
          if (next === "running") runtime.lastUse = this.now();
        } else if (before !== next) {
          runtime.booted = false;
          if (next === "running") runtime.lastUse = this.now();
        }
      }
      if (online && was === "running" && next === "stopped")
        runtime.current?.end(refusal("DEVICE_NOT_RUNNING"));
    }
    if (managed) {
      if (online) runtime.seen = true;
      // The state before the Mac went away, kept until it is there again.
      runtime.away = online ? null : (runtime.away ?? (runtime.seen ? prior : null));
    }
    if (!online) {
      runtime.hold?.end("offline");
      runtime.current?.end(refusal("DEVICE_UNAVAILABLE", 409, { reason }));
    }
    this.signal();
  }
  /** Tells everyone that the view changed. */
  signal() {
    quiet(() => this.changed());
    for (const listener of [...this.watchers]) quiet(listener);
  }
  /** `listener()` hears every change of the view. Returns its removal. */
  onChanged(listener) {
    this.watchers.add(listener);
    return () => this.watchers.delete(listener);
  }
  /** Reports `action` on the device of `record` by `caller` to the audit log. */
  audited(action, record, caller) {
    quiet(() =>
      this.audit?.({
        action,
        device: { id: record.id, name: record.name },
        caller: { kind: caller?.kind, ...(caller?.id && { id: caller.id }) },
      }),
    );
  }
  /** Whether the source still has a process for the device of `record`. */
  live(record) {
    return (this.sources[record.source]?.state(record).state ?? "stopped") !== "stopped";
  }
  /** Measures the size of the device of `record` on disk, for the view. */
  async measure(record) {
    const runtime = this.runtimes.get(record.id);
    if (!runtime) return;
    try {
      runtime.diskBytes = await this.sourceOf(record).diskBytes(record);
    } catch {
      runtime.diskBytes = null;
    }
  }
  /** Null, a host code or DEVICES_NOT_INSTALLED: why no device can run now. */
  availability() {
    return this.sdk.available();
  }
  /**
   * Null, or why `caller` can reach no device at all now, for the tools' gates: the
   * emulators' reason (`availability()`, the SDK's) unless `caller` may use a
   * device of a bridge (a phone or a simulator), whose own availability is asked at
   * the call (`availabilityOf`). Without a `caller`, for the whole host, any such
   * device counts.
   */
  reachable(caller = null) {
    const reason = this.availability();
    if (!reason) return null;
    const phone = this.store
      .list()
      .some(
        (record) =>
          !!record.bridge && (!caller || this.access.permission(caller, record).use),
      );
    return phone ? null : reason;
  }
  /**
   * The devices that hold a running slot, as device-admission.js reads them. A
   * device that failed to stop still has its process and counts.
   */
  running() {
    const live = (record, { state }) =>
      slots.includes(state) || (state === "failed" && this.live(record));
    return this.store
      .list()
      .filter((record) => this.counted(record))
      .map((record) => [record, this.runtimeOf(record)])
      .filter(([record, runtime]) => live(record, runtime))
      .map(([{ id }, { state, lastUse, viewers, hold, pending }]) => {
        return {
          id,
          state,
          lastUse: lastUse ?? 0,
          viewers,
          held: !!hold,
          queued: pending,
        };
      });
  }
  #view(record) {
    return deviceView(record, this.runtimeOf(record), {
      live: this.live(record),
      gone: record.creator.kind !== "owner" && !this.creatorExists(record.creator),
      assignments: this.access.assignments(record.id),
      pinned: this.sdk.manifest.image.id,
      placeName: record.bridge
        ? (this.sources[record.source]?.placeName?.(record) ?? null)
        : null,
    });
  }
  /** What `GET /api/devices` answers and the `devices` topic carries. */
  view() {
    const reason = this.availability();
    const devices = this.store.list();
    return {
      availability: { available: !reason, reason },
      settings: this.settings(),
      counts: {
        total: devices.filter((record) => this.counted(record)).length,
        running: this.running().length,
        phones: devices.filter((record) => record.kind === "phone").length,
      },
      devices: devices.map((record) => this.#view(record)),
    };
  }
  /**
   * `{ state, operation }` of device `id` as it is known in memory, or null for a
   * device nobody has asked about: no record is read and no view is built.
   */
  status(id) {
    const runtime = this.runtimes.get(id);
    return runtime ? { state: runtime.state, operation: runtime.operation } : null;
  }
  /** When device `id` was last reset, or null. Throws DEVICE_NOT_FOUND (404). */
  resetAt(id) {
    return this.store.get(id).resetAt ?? null;
  }
  /** The view of one device. Throws DEVICE_NOT_FOUND (404). */
  device(id) {
    return this.#view(this.store.get(id));
  }
  settings() {
    return { ...this.limits };
  }
  /** Changes the limits. Throws DEVICES_SETTINGS_INVALID (400). */
  configure({ maxDevices, maxRunning } = {}) {
    const patch = {
      ...(maxDevices !== undefined && { maxDevices }),
      ...(maxRunning !== undefined && { maxRunning }),
    };
    const stored = writeDeviceSettings(this.dataDir, patch);
    this.limits = { maxDevices: stored.maxDevices, maxRunning: stored.maxRunning };
    this.signal();
    return this.settings();
  }
  /** The loopback ports the devices' processes hold now. */
  ports() {
    return this.store
      .list()
      .flatMap((record) => this.sources[record.source]?.ports(record) ?? []);
  }
  /** A device runs, starts or stops (the SDK must not change under it). */
  inUse() {
    return this.running().length > 0;
  }
  /** The system images the devices were made with; an update keeps them. */
  imagesInUse() {
    const records = this.store.list().filter((record) => this.counted(record));
    return [...new Set(records.map((record) => record.image))];
  }

  /** `{ use, manage }` of `caller` for device `id`. Throws DEVICE_NOT_FOUND (404). */
  permission(caller, id) {
    return this.access.permission(caller, this.store.get(id));
  }
  /** The devices `caller` may use: `[{ ...device view, manage }]`. */
  devicesFor(caller) {
    return this.store.list().flatMap((record) => {
      const { use, manage } = this.permission(caller, record.id);
      return use ? [{ ...this.#view(record), manage }] : [];
    });
  }
  /** `resolver(callerId) -> [{ deviceId, manage }]` for callers of `kind`. */
  registerGrants(kind, resolver) {
    this.access.registerGrants(kind, resolver);
  }
  /** `lister(deviceId) -> [{ kind, id, name, manage }]`, shown in the view. */
  registerAssignments(kind, lister) {
    this.access.registerAssignments(kind, lister);
  }
  /** `listener(deviceId)` hears every removed device. Returns its removal. */
  onRemoved(listener) {
    this.removed.add(listener);
    return () => this.removed.delete(listener);
  }
  /** Drops the record and the runtime of a device that was removed, and says so. */
  forget(record) {
    const runtime = this.runtimes.get(record.id);
    for (const request of runtime?.requests.values() ?? [])
      this.timers.clearTimeout(request.timer);
    runtime?.requests.clear();
    this.store.remove(record.id);
    // After the record is gone: whoever hears of the hold's end finds no device.
    runtime?.hold?.end("removed");
    this.runtimes.delete(record.id);
    for (const listener of this.removed) quiet(() => listener(record.id));
  }
  /**
   * Forgets every device of bridge `bridgeId` (it was unpaired): its phones and its
   * simulators, each as the owner's delete forgets a phone: a call that runs on it
   * ends with DEVICE_UNAVAILABLE (DEVICE_BRIDGE_UNPAIRED), a call that waits finds
   * no device, the hold ends, and whoever hears of removed devices drops it.
   * Nothing reaches a phone or the Mac: a simulator AgentPier created there stays.
   * Returns the ids.
   */
  forgetBridge(bridgeId) {
    const records = this.store.onBridge(bridgeId);
    for (const record of records) {
      const reason = "DEVICE_BRIDGE_UNPAIRED";
      this.runtimes
        .get(record.id)
        ?.current?.end(refusal("DEVICE_UNAVAILABLE", 409, { reason }));
      this.forget(record);
      this.audited("device.forgotten", record, { kind: "owner" });
    }
    if (records.length) this.signal();
    return records.map((record) => record.id);
  }
  /**
   * What goes on with each device (phone or simulator) of bridge `bridgeId`, for
   * whether the bridge is idle (device-bridges/bridge-idle.js): `[{ id, held,
   * viewers, pending, current, lastUse }]`.
   */
  bridgeActivity(bridgeId) {
    return this.store.onBridge(bridgeId).map((record) => {
      const runtime = this.runtimes.get(record.id);
      return {
        id: record.id,
        held: !!runtime?.hold,
        viewers: runtime?.viewers ?? 0,
        pending: runtime?.pending ?? 0,
        current: !!runtime?.current,
        lastUse: runtime?.lastUse ?? record.lastUsedAt ?? null,
      };
    });
  }
  /**
   * The owner holds device `id` for `ms`: other callers are refused meanwhile, and
   * the device is neither stopped for another nor by the idle stop before its cap.
   * A call of an agent or a session that runs on the device right now is ended (its
   * caller reads DEVICE_HELD and waits for the hand-back), so the owner's first
   * input does not wait for it; what that call had begun may be half done (a file
   * half copied, a command killed).
   * `by` names the holder in the view; `onEnd(reason, waiting)` hears the hold's end
   * with the agents and sessions that asked for it or were refused during it
   * (device-access.js `ownerHold`). Returns `{ release(reason), extend(ms), until }`;
   * a new hold replaces an earlier one.
   */
  hold(id, { ms, by, onEnd } = {}) {
    const runtime = this.runtimeOf(this.store.get(id));
    const handle = ownerHold(runtime, ms, {
      now: this.now,
      timers: this.timers,
      changed: () => this.signal(),
      by,
      onEnd,
    });
    if (runtime.current && !runtime.current.owner)
      runtime.current.end(refusal("DEVICE_HELD"));
    return handle;
  }
  /**
   * How the owner's video reaches the running device `id`, beside its queue
   * (`{ exec, spawnOn, connect }`, device-transport.js): the stream neither waits
   * for tool calls nor holds them up, and it is no use of the device. Null while the
   * device does not run or is being reset or deleted, and for a source that cannot
   * run the helper.
   */
  transport(id) {
    const runtime = this.runtimes.get(id);
    if (!runtime || runtime.state !== "running" || runtime.operation) return null;
    const record = this.store.get(id);
    const transport = deviceTransport(this.sourceOf(record), record);
    return transport.spawnOn && transport.connect ? transport : null;
  }
  /**
   * The typed iOS operations of device `id` beside its queue (`{ ios, iosStream }`
   * of device-transport.js), for the owner's video of a simulator
   * (ios/ios-live-screen.js); null while it does not run, is reset or deleted, or
   * its source has none.
   */
  iosTransport(id) {
    const runtime = this.runtimes.get(id);
    if (!runtime || runtime.state !== "running" || runtime.operation) return null;
    const record = this.store.get(id);
    const transport = deviceTransport(this.sourceOf(record), record);
    return transport.ios && transport.iosStream ? transport : null;
  }
  /**
   * The owner's input reached device `id` beside its queue (a touch or a key over
   * the video session's control socket): it counts as use, like an input that ran
   * as a command.
   */
  ownerInput(id) {
    const runtime = this.runtimes.get(id);
    if (runtime) runtime.ownerInputAt = this.now();
    if (runtime?.state === "running") runtime.lastUse = this.now();
  }
  /**
   * When the owner last gave input to device `id` (over its video or as a call of
   * theirs), or 0: what a tool remembered of a phone's lock screen before that is
   * stale (phone-lock.js).
   */
  ownerInputAt(id) {
    return this.runtimes.get(id)?.ownerInputAt ?? 0;
  }
  /**
   * Whether an adb call on device `id` would run at once: it runs, has no reset or
   * delete, and nothing runs or waits on its queue. The owner's view reads the
   * screen only then, so a frame never waits in front of a tool call.
   */
  quiet(id) {
    const runtime = this.runtimes.get(id);
    return (
      !!runtime && runtime.state === "running" && !runtime.operation && !runtime.pending
    );
  }
  /**
   * `caller` (an agent or a session that may use device `id`) asks the owner to
   * take it over, with a short `reason`. The request shows in the view
   * (`takeoverRequests`) until the owner takes the device, dismisses it or
   * `requestMs` passed; a caller has one request per device, a new one replaces it.
   * While the owner holds the device already, nothing is shown: the caller is noted
   * as waiting for the hand-back. Returns `{ held }`. Throws DEVICE_FORBIDDEN (403)
   * and DEVICE_NOT_FOUND (404).
   */
  requestTakeover(id, caller, { reason = "" } = {}) {
    const record = this.store.get(id);
    if (caller?.kind === "owner" || !this.access.permission(caller, record).use)
      throw refusal("DEVICE_FORBIDDEN", 403);
    const runtime = this.runtimeOf(record);
    if (runtime.hold) {
      remember(runtime.hold.waiting, caller);
      return { held: true };
    }
    const key = callerKey(caller);
    this.timers.clearTimeout(runtime.requests.get(key)?.timer);
    const timer = this.timers.setTimeout(() => {
      if (runtime.requests.get(key)?.timer !== timer) return;
      runtime.requests.delete(key);
      this.signal();
    }, this.requestMs);
    timer?.unref?.();
    remember(runtime.requests, caller, {
      reason: typeof reason === "string" ? reason.slice(0, 300) : "",
      at: this.now(),
      timer,
    });
    this.signal();
    return { held: false };
  }
  /** The owner dismisses every takeover request of device `id`; nobody is told. */
  dismissTakeoverRequests(id) {
    const runtime = this.runtimeOf(this.store.get(id));
    if (!runtime.requests.size) return;
    for (const request of runtime.requests.values())
      this.timers.clearTimeout(request.timer);
    runtime.requests.clear();
    this.signal();
  }
  /**
   * What `caller` has to do with device `id` right now, for the views of one
   * agent's or one session's devices: `{ usedAt, takeoverRequested }`.
   */
  involvement(caller, id) {
    const runtime = this.runtimes.get(id);
    const key = callerKey(caller);
    return {
      usedAt: runtime?.users.get(key)?.at ?? null,
      takeoverRequested: !!runtime?.requests.has(key),
    };
  }
  /** Until when the owner holds device `id`, or null. */
  heldUntil(id) {
    return this.runtimeOf(this.store.get(id)).hold?.until ?? null;
  }
  /** A viewer looks at device `id`. Returns the function that ends it. */
  watch(id) {
    const runtime = this.runtimeOf(this.store.get(id));
    runtime.viewers++;
    this.signal();
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      runtime.viewers--;
      this.signal();
    };
  }
}
