import { SyncQueue } from "../../lib/sync-queue.js";
import { callerKey, manageable, remember } from "./device-access.js";
import { admit } from "./device-admission.js";
import { addFound, createDevice, settleDraft, sourceDevices } from "./device-create.js";
import { DeviceRegistry, refusal } from "./device-registry.js";
import { failureOf } from "./device-runtime.js";
import { deviceTransport } from "./device-transport.js";

// What a phone or a found simulator cannot do: `action` is "create", "reset" or
// "delete".
const unsupported = (action) => refusal("DEVICE_NOT_SUPPORTED", 409, { action });

/*
 * Android devices as the rest of AgentPier uses them. This is their lifecycle:
 * create, start, stop, reset, delete, adb calls, the idle stop, and what happens at
 * server start and at shutdown. The records, the limits, the view, the owner's hold
 * and the rule of who may use or manage a device are the registry's
 * (device-registry.js), which this class extends. How a device exists and runs is
 * its source's business (device-source.js); the service talks to a running device
 * through `adb()` only.
 *
 * State lives in memory (device-runtime.js): a device is `stopped`, `starting`,
 * `running`, `stopping` or `failed` (with `failure: { code, at, reason? }`); after a
 * restart nothing runs, because `start()` lets the sources reclaim what an earlier
 * process left. Every call waits for that reclaim (`ready`), so nothing boots beside
 * it.
 *
 * Two kinds of queue keep it orderly:
 * - one queue for the whole service on which every decision about the limits is
 *   taken (a start reserves its slot there before it boots), so two starts never
 *   both see the last free slot;
 * - one queue per device, on which its lifecycle operations and adb calls run one
 *   after another. A stop, reset or delete does not wait for a boot on that queue:
 *   it aborts the boot and then takes its turn.
 *
 * While every device is removed for an uninstall (`removeAll`), no call and no
 * create begins; and that removal begins only while no device runs, has an
 * operation or has calls waiting.
 *
 * Refusals carry a stable `code` and an HTTP `status`.
 */
export class DeviceService extends DeviceRegistry {
  /**
   * The options of DeviceRegistry, and:
   *
   * - `idleMs`: a running device stops after this long without a call, or after
   *   `idleCapMs` while it is viewed or held; `busyMs`: how long after a call a device
   *   counts as in use; `sweepMs`: how often the idle stop looks.
   */
  constructor({
    idleMs = 900000,
    idleCapMs = 3600000,
    busyMs = 300000,
    sweepMs = 60000,
    ...registry
  }) {
    super(registry);
    Object.assign(this, { idleMs, idleCapMs, busyMs, sweepMs });
    this.admission = new SyncQueue();
    this.sweepTimer = null;
    this.closed = false;
    // Settles when the reclaim of start() is over; every call waits for it.
    this.ready = Promise.resolve();
    // Every device is being removed for an uninstall.
    this.removing = false;
    // The records whose device a source creates now (after the admission queue).
    this.creating = new Set();
  }
  #enqueue(runtime, task) {
    runtime.pending++;
    return runtime.queue
      .run(async () => {
        await this.ready;
        return task();
      })
      .finally(() => runtime.pending--);
  }
  // Nothing begins on an emulator while every one is being removed.
  #open(record = { source: "emulator" }) {
    if (this.removing && this.counted(record))
      throw refusal("DEVICE_UNAVAILABLE", 409, { reason: "DEVICES_OPERATION_RUNNING" });
  }
  #usable(record) {
    const reason = this.closed ? "DEVICES_SHUTTING_DOWN" : this.availabilityOf(record);
    if (reason) throw refusal("DEVICE_UNAVAILABLE", 409, { reason });
  }
  // While the owner holds a device, nobody else acts on it; who was refused hears
  // of the hand-back.
  #free(runtime, caller) {
    if (!runtime.hold || caller?.kind === "owner") return;
    if (caller?.kind && caller.id) remember(runtime.hold.waiting, caller);
    throw refusal("DEVICE_HELD");
  }
  // An agent or a session used the device. The view names it; a caller that keeps
  // using a device signals at most once a minute.
  #used(runtime, caller) {
    if (!caller?.id || caller.kind === "owner") return;
    const at = this.now();
    const earlier = runtime.users.get(callerKey(caller))?.at;
    remember(runtime.users, caller, { at });
    if (earlier === undefined || at - earlier >= 60000) this.signal();
  }
  // Checks `caller`, an uninstall, the hold and a running reset or delete. Returns
  // the runtime.
  #enter(id, caller, need, { held = true } = {}) {
    if (!this.permission(caller, id)[need]) throw refusal("DEVICE_FORBIDDEN", 403);
    const record = this.store.get(id);
    this.#open(record);
    const runtime = this.runtimeOf(record);
    if (held) this.#free(runtime, caller);
    if (runtime.operation) throw refusal("DEVICE_BUSY");
    return runtime;
  }
  // At a call's turn on the device's queue: the owner may have taken the device
  // away from the caller, or for themselves, while the call waited.
  #turn(id, caller, need, runtime, { held = true } = {}) {
    if (!this.permission(caller, id)[need]) throw refusal("DEVICE_FORBIDDEN", 403);
    // What only the caller's own feature knows of this call (device-access.js).
    caller?.admit?.();
    if (held) this.#free(runtime, caller);
  }

  /**
   * Creates a device for `creator` (`{ kind, id, name }`) on `source` and returns
   * its view; nothing boots (device-create.js). `options` are the source's
   * (`{ bridgeId, deviceType, runtime }` for "simulator"). Throws
   * DEVICE_NOT_SUPPORTED for a source that does not manage its devices,
   * DEVICE_UNAVAILABLE (with `reason`; DEVICES_OPERATION_RUNNING while every device
   * is removed), DEVICE_LIMIT_TOTAL (the host's, for emulators), a refusal of the
   * source's `admit`, DEVICE_NAME_INVALID (400), DEVICE_NAME_TAKEN or a refusal of
   * the source's create. `admit()` is asked when the create's turn comes, as a
   * caller's `admit` is for a call on a device (device-access.js): a create may
   * wait behind another one, an idle device's stop or the reclaim of a start, and
   * what it throws refuses it.
   */
  create(request) {
    return createDevice(this, request, {
      open: (record) => this.#open(record),
      usable: (record) => this.#usable(record),
    });
  }
  // Takes a running slot for device `id`, stopping an idle device when none is free.
  // `signal` is the boot's: a start that was aborted while it waited takes none.
  async #admit(id, signal) {
    const cancelled = () => {
      if (signal.aborted) throw refusal("DEVICE_START_CANCELLED");
    };
    cancelled();
    this.#usable(this.store.get(id));
    for (;;) {
      const decision = admit({
        running: this.running(),
        limit: this.limits.maxRunning,
        now: this.now(),
        busyMs: this.busyMs,
        idleCapMs: this.idleCapMs,
        wanted: id,
      });
      if (!decision.ok) throw refusal(decision.code);
      if (!decision.evict) break;
      // Its queue is empty, so the stop runs at once; it is over before the slot
      // counts as free.
      const victim = this.runtimeOf(this.store.get(decision.evict));
      await this.#enqueue(victim, () => this.#stop(decision.evict)).catch(() => {
        throw refusal("DEVICE_LIMIT_RUNNING");
      });
    }
    cancelled();
    // The device may be gone by now: DEVICE_NOT_FOUND then.
    const runtime = this.runtimeOf(this.store.get(id));
    runtime.state = "starting";
    runtime.failure = null;
    this.signal();
  }
  // On the admission queue, for a device of a managed source that is not counted (a
  // simulator): the source's own limits instead of the host's slots.
  #admitOwn(id, signal) {
    if (signal.aborted) throw refusal("DEVICE_START_CANCELLED");
    const record = this.store.get(id);
    this.#usable(record);
    this.sourceOf(record).admit?.(record, "start", {
      devices: sourceDevices(this, record.source),
    });
    const runtime = this.runtimeOf(record);
    runtime.state = "starting";
    runtime.failure = null;
    this.signal();
  }
  // On the device's queue: boots it unless it runs.
  async #boot(id) {
    const record = this.store.get(id);
    const runtime = this.runtimeOf(record);
    if (runtime.state === "running") return;
    const boot = new AbortController();
    runtime.boot = boot;
    // A device that is not counted takes no slot: a phone runs while it is there, a
    // simulator is admitted by its source.
    const counted = this.counted(record);
    const managed = this.managed(record);
    try {
      if (counted) await this.admission.run(() => this.#admit(id, boot.signal));
      else if (managed) await this.admission.run(() => this.#admitOwn(id, boot.signal));
      else this.#usable(record);
      try {
        const { signal } = boot;
        const started = await this.sourceOf(record).start(record, { signal });
        // A phone that went away while it was asked for is not there.
        const gone = !counted && this.availabilityOf(record);
        if (gone) throw refusal("DEVICE_UNAVAILABLE", 409, { reason: gone });
        runtime.state = "running";
        runtime.booted = true;
        runtime.missed = null;
        runtime.lastUse = this.now();
        this.store.patch(id, {
          lastUsedAt: runtime.lastUse,
          ...(started?.provisioned && { provisioned: true }),
        });
      } catch (error) {
        // A phone, or a simulator that is not there, is stopped, not failed.
        const away = !counted && (!managed || !!this.availabilityOf(record));
        const cancelled = error?.code === "DEVICE_START_CANCELLED" || away;
        runtime.state = cancelled ? "stopped" : "failed";
        runtime.failure = cancelled
          ? null
          : failureOf(error, "DEVICE_START_FAILED", this.now());
        // A simulator that came up all the same was booted by AgentPier.
        if (managed && !counted && !away && runtime.missed === "running") {
          this.#caughtUp(runtime);
          runtime.booted = true;
        }
        runtime.missed = null;
        throw error;
      } finally {
        this.signal();
      }
    } finally {
      if (runtime.boot === boot) runtime.boot = null;
    }
  }
  // On the device's queue: stops it, whatever state it is in.
  async #stop(id) {
    const record = this.store.get(id);
    const runtime = this.runtimeOf(record);
    if (runtime.state === "stopped") return;
    runtime.state = "stopping";
    this.signal();
    let failure = null;
    try {
      await this.sourceOf(record).stop(record);
    } catch (error) {
      failure = failureOf(error, "DEVICE_STOP_FAILED", this.now());
      throw error;
    } finally {
      if (runtime.lastUse !== record.lastUsedAt)
        this.store.patch(id, { lastUsedAt: runtime.lastUse });
      await this.measure(record);
      // Last of all: whoever sees the device stopped finds nothing of this stop
      // left on its queue (an uninstall would be refused while there is).
      runtime.state = failure ? "failed" : "stopped";
      runtime.failure = failure;
      if (!failure || !this.#caughtUp(runtime)) runtime.missed = null;
      if (runtime.state === "stopped") runtime.booted = false;
      this.signal();
    }
  }
  // What a simulator's presence reported while AgentPier's own operation on it ran
  // (`missed`, device-registry.js), applied once that operation failed. Returns
  // whether there was one.
  #caughtUp(runtime) {
    const missed = runtime.missed;
    runtime.missed = null;
    if (!missed) return false;
    runtime.state = missed;
    runtime.failure = null;
    if (missed === "stopped") runtime.booted = false;
    return true;
  }
  /**
   * The owner adds what a bridge found: a phone, a simulator or an iPhone
   * (`source` "bridge", "simulator" or "iphone"; device-create.js `addFound`).
   */
  addFound(source, request) {
    return addFound(this, source, request);
  }
  /**
   * A source resolved a record whose create left no identity: it takes
   * `identity`, or goes when that is null (device-create.js `settleDraft`).
   */
  settleDraft(id, identity) {
    settleDraft(this, id, identity);
  }
  /**
   * Starts device `id` and resolves its view once it runs. Throws
   * DEVICE_LIMIT_RUNNING when every slot is taken by a device in use, DEVICE_BUSY,
   * DEVICE_FORBIDDEN (403), DEVICE_UNAVAILABLE or the source's start failure.
   */
  async startDevice(id, { caller } = {}) {
    const runtime = this.#enter(id, caller, "use", { held: false });
    await this.#enqueue(runtime, async () => {
      this.#turn(id, caller, "use", runtime, { held: false });
      await this.#boot(id);
      this.#used(runtime, caller);
    });
    return this.device(id);
  }
  /**
   * Stops device `id` after the calls that wait for it; a boot in progress is
   * aborted (its start rejects with DEVICE_START_CANCELLED). A device whose earlier
   * stop failed is stopped again. Resolves its view. A phone is not stopped; a
   * simulator is shut down, whoever booted it.
   */
  async stopDevice(id, { caller } = {}) {
    const runtime = this.#enter(id, caller, "use");
    if (!this.managed(this.store.get(id))) return this.device(id);
    runtime.boot?.abort();
    await this.#enqueue(runtime, () => {
      this.#turn(id, caller, "use", runtime);
      return this.#stop(id);
    });
    return this.device(id);
  }
  // A reset or delete: announced at once, run on the device's queue. A boot in
  // progress is aborted for it.
  async #operate(id, caller, operation, work) {
    const runtime = this.#enter(id, caller, "manage");
    runtime.boot?.abort();
    runtime.operation = operation;
    this.signal();
    try {
      return await this.#enqueue(runtime, () => {
        this.#turn(id, caller, "manage", runtime);
        return work(this.store.get(id), runtime);
      });
    } finally {
      runtime.operation = null;
      this.signal();
    }
  }
  // After a source operation that stops the device itself.
  #settle(record, runtime) {
    // A simulator's own report, when one came meanwhile, is the latest word.
    if (this.#caughtUp(runtime)) return;
    const { state } = this.sourceOf(record).state(record);
    runtime.state = state;
    if (state === "stopped") runtime.failure = null;
  }
  /**
   * Returns device `id` to the factory state on the pinned image; id, name and
   * assignments stay. Needs `manage`. Resolves the device's view. A phone, and a
   * simulator AgentPier found, is not AgentPier's to reset: DEVICE_NOT_SUPPORTED.
   */
  async reset(id, { caller } = {}) {
    // By the record itself: whatever its source, a phone has no files to reset.
    if (!manageable(this.store.get(id))) throw unsupported("reset");
    await this.#operate(id, caller, "reset", async (record, runtime) => {
      try {
        const { image } = await this.sourceOf(record).reset(record);
        this.store.patch(id, { image, provisioned: false, resetAt: this.now() });
        this.audited("device.reset", record, caller);
      } finally {
        this.#settle(record, runtime);
        await this.measure(record);
      }
    });
    return this.device(id);
  }
  /**
   * Deletes device `id` with everything on it. Needs `manage`. A phone, and a
   * simulator AgentPier found, is only forgotten, by the owner alone
   * (DEVICE_NOT_SUPPORTED for anyone else): its record goes, and nothing reaches it.
   * The source then tidies up what is its own there (an iPhone's Mac removes
   * AgentPier's UI driver from it), which this waits for as long as the source
   * bounds it (IphoneSource#forgotten).
   */
  async remove(id, { caller } = {}) {
    // By the record itself: only those are forgotten, an emulator always removed.
    if (!manageable(this.store.get(id))) {
      if (caller?.kind !== "owner") throw unsupported("delete");
      let tidied = null;
      const result = await this.#operate(id, caller, "delete", (record) => {
        this.forget(record);
        this.audited("device.forgotten", record, caller);
        // The source tidies up what is its own there (an iPhone's UI driver).
        tidied = this.sourceOf(record).forgotten?.(record) ?? null;
      });
      await tidied;
      return result;
    }
    await this.#operate(id, caller, "delete", async (record, runtime) => {
      try {
        await this.sourceOf(record).remove(record);
      } catch (error) {
        this.#settle(record, runtime);
        throw error;
      }
      this.forget(record);
      this.audited("device.deleted", record, caller);
    });
  }
  // Throws while a device holds a slot, has an operation, or has calls that wait.
  #idle() {
    if (this.inUse()) throw refusal("DEVICES_IN_USE");
    for (const record of this.store.list()) {
      const runtime = this.counted(record) && this.runtimes.get(record.id);
      if (runtime && (runtime.operation || runtime.pending)) throw refusal("DEVICE_BUSY");
    }
  }
  /**
   * Deletes every device, before the SDK is removed. Throws DEVICES_IN_USE while one
   * runs, starts or stops, DEVICE_BUSY while one is reset or deleted or has calls
   * waiting, and DEVICE_UNAVAILABLE (`reason` DEVICES_OPERATION_RUNNING) while
   * another removal runs. Until it is over, every call on a device and every create
   * is refused with that DEVICE_UNAVAILABLE.
   */
  async removeAll() {
    this.#open();
    this.#idle();
    this.removing = true;
    try {
      await this.admission.run(async () => {
        await this.ready;
        // A create that waited before this one may have added a device; nothing else
        // began since.
        this.#idle();
        for (const record of this.store.list()) {
          if (!this.counted(record)) continue;
          await this.sourceOf(record).remove(record);
          this.forget(record);
          this.audited("device.deleted", record, { kind: "owner" });
        }
      });
    } finally {
      this.removing = false;
      this.signal();
    }
  }
  /**
   * Runs `adb <args>` on device `id`, after the calls that wait for it, and resolves
   * `{ stdout, stderr, code, truncated }`. A stopped device is started first unless
   * `start` is false (DEVICE_NOT_RUNNING then). Throws DEVICE_HELD while the owner
   * holds the device and the caller is someone else, DEVICE_BUSY during a reset or
   * delete, DEVICE_FORBIDDEN (403), DEVICE_ADB_CANCELLED when `signal` has aborted
   * by the call's turn, or what the start throws. The grant and the hold are checked
   * when the call arrives, again at its turn and again after a boot it waited for,
   * as for a start, stop, reset and delete; and a call of an agent or a session
   * that runs when the owner takes the device is ended with DEVICE_HELD (`hold`).
   * With `use: false` the call does not count as use of the device (the idle stop
   * and the choice of a device to stop for another ignore it): the owner's view
   * reads the screen that way. The other options are AdbClient#exec's: `timeoutMs`,
   * `maxBytes`, `input`, `signal`, `encoding`, `onData`.
   */
  adb(id, args, { caller, start = true, use = true, signal, ...options } = {}) {
    return this.call(id, ({ exec }) => exec(args, options), {
      caller,
      start,
      use,
      signal,
    });
  }
  /**
   * One call on device `id` that is more than one adb command (typing through the
   * clipboard, device-typing.js): `work({ exec, spawnOn, connect, signal })` runs at
   * the call's turn on the device's queue, under the rules of `adb()` above, and
   * what it resolves is the answer. `exec(args, options)` is an adb command on the
   * device; `spawnOn` and `connect` are the source's (device-source.js), null when
   * it has none; `signal` aborts when the caller's own `signal` does or when the
   * owner takes the device, and every `exec` ends with it. A `work` that the
   * takeover ended answers DEVICE_HELD, whatever it threw.
   */
  async call(id, work, { caller, start = true, use = true, signal: asked } = {}) {
    const options = { signal: asked };
    const runtime = this.#enter(id, caller, "use");
    return this.#enqueue(runtime, async () => {
      this.#turn(id, caller, "use", runtime);
      const record = this.store.get(id);
      // A caller that is gone, or whose call ended at its deadline while it waited,
      // starts no device and runs nothing.
      if (options.signal?.aborted) throw refusal("DEVICE_ADB_CANCELLED");
      if (runtime.state !== "running") {
        if (!start) throw refusal("DEVICE_NOT_RUNNING");
        await this.#boot(id);
        // The owner may have taken the device while it booted.
        this.#free(runtime, caller);
      }
      const touch = () => {
        if (use) runtime.lastUse = this.now();
      };
      touch();
      if (use) this.#used(runtime, caller);
      if (use && caller?.kind === "owner") runtime.ownerInputAt = this.now();
      // What ends this call: the owner takes the device (DEVICE_HELD, not for the
      // owner's own calls), or the device goes away (DEVICE_UNAVAILABLE).
      const ended = new AbortController();
      const signal = options.signal
        ? AbortSignal.any([options.signal, ended.signal])
        : ended.signal;
      const current = { owner: caller?.kind === "owner", end: (why) => ended.abort(why) };
      runtime.current = current;
      try {
        const source = this.sourceOf(record);
        return await work({ ...deviceTransport(source, record, signal), signal });
      } catch (error) {
        if (ended.signal.aborted && !options.signal?.aborted) {
          const why = ended.signal.reason;
          if (why?.code === "DEVICE_HELD" && runtime.hold)
            remember(runtime.hold.waiting, caller);
          throw why;
        }
        throw error;
      } finally {
        if (runtime.current === current) runtime.current = null;
        touch();
      }
    });
  }
  /**
   * Stops every running device that was not used for too long: the emulators, and
   * the simulators AgentPier created and booted itself; never a phone, a simulator
   * it found, or one the owner booted outside AgentPier.
   */
  async sweep() {
    const now = this.now();
    await Promise.all(
      this.store.list().map((record) => {
        // A simulator AgentPier created and booted; never one booted outside it.
        const runtime = this.runtimeOf(record);
        const own = this.managed(record) && record.owned === true && runtime.booted;
        if (!this.counted(record) && !own) return;
        if (runtime.state !== "running" || runtime.pending || runtime.operation) return;
        const kept = runtime.viewers > 0 || runtime.hold;
        if (now - (runtime.lastUse ?? 0) < (kept ? this.idleCapMs : this.idleMs)) return;
        return this.#enqueue(runtime, () => this.#stop(record.id)).catch(() => {});
      }),
    );
  }
  #schedule() {
    if (this.closed) return;
    this.sweepTimer = this.timers.setTimeout(async () => {
      await this.sweep().catch(() => {});
      this.#schedule();
    }, this.sweepMs);
    this.sweepTimer?.unref?.();
  }
  /**
   * At server start: the sources stop what an earlier process left running; then the
   * idle stop begins. Never throws. The routes are mounted by then, so calls may
   * arrive meanwhile: each waits until the leftovers are gone (`ready`), and what it
   * starts afterwards is not touched here.
   */
  async start() {
    const earlier = this.ready;
    const reclaim = async () => {
      await earlier;
      const records = this.store.list();
      for (const [name, source] of Object.entries(this.sources))
        try {
          await source.reclaim(records.filter((record) => record.source === name));
        } catch (error) {
          // The calls that wait go on all the same.
          console.warn(`Android devices: reclaim failed (${error?.code || "unknown"}).`);
        }
      return records;
    };
    const reclaimed = reclaim();
    this.ready = reclaimed.then(() => {});
    const records = await reclaimed;
    // No state is set here: a new process knows every device as stopped, and what a
    // source did not reclaim (a device this very process runs) keeps its slot.
    for (const record of records) this.runtimeOf(record);
    await Promise.all(records.map((record) => this.measure(record)));
    this.#schedule();
    this.signal();
  }
  /**
   * Stops every device for a shutdown and returns after `graceMs` at the latest;
   * what is left then, the next start reclaims. Nothing starts afterwards.
   */
  async shutdown({ graceMs = 3000 } = {}) {
    this.closed = true;
    this.timers.clearTimeout(this.sweepTimer);
    for (const runtime of this.runtimes.values()) {
      if (runtime.hold) this.timers.clearTimeout(runtime.hold.timer);
      for (const request of runtime.requests.values())
        this.timers.clearTimeout(request.timer);
    }
    let timer;
    const bound = new Promise((resolve) => {
      timer = this.timers.setTimeout(resolve, graceMs);
    });
    // The sources get less than the bound, so their last resort still happens.
    const closing = Promise.all(
      Object.values(this.sources).map((source) =>
        source.close({ graceMs: Math.floor((graceMs * 2) / 3) }).catch(() => {}),
      ),
    );
    await Promise.race([closing, bound]);
    this.timers.clearTimeout(timer);
  }
}
