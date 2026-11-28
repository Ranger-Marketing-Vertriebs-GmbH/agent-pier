import { commandFailed } from "./device-input.js";
import { ownerInput } from "./device-owner-input.js";
import { refusal } from "./device-registry.js";

// Without owner input for this long the device goes back to the agents and
// sessions; a minute before, the owner is warned. A holder whose every view closed
// gets a short grace to come back (a reload, a dropped phone connection). The same
// times as the agent browser's takeover (assistants/browser-takeover.js).
export const leaseMs = 10 * 60 * 1000;
export const warnMs = 60 * 1000;
export const graceMs = 30 * 1000;
// Input renews the lease at most this often, so the device view (topic `devices`)
// is not pushed with every tap: the lease ends 10 minutes after the last renewal,
// which is at most this long before the last input.
export const renewMs = 10 * 1000;
// The owner's inputs that may wait for the device at once; a further one is
// dropped (DEVICE_INPUT_DROPPED) instead of piling up behind a slow device.
export const maxInputs = 8;

const ownerCaller = Object.freeze({ kind: "owner" });

/**
 * The owner's control lease on one device (docs/devices.md "Take a device over").
 * One holder at a time: a login session of the owner's. The lease is the device
 * service's hold (DeviceService#hold), which refuses the calls of agents and
 * sessions meanwhile, ends the one that runs, and collects who asked for the
 * takeover or was refused during it. The owner's input goes through the device's
 * queue like every call, as the owner.
 *
 * The lease ends on hand-back ("owner"), after `leaseMs` without input ("timeout"),
 * when the holder's views stay closed for `graceMs` or its login ended ("left"),
 * when the device no
 * longer runs ("stopped"), is reset ("reset") or is deleted ("removed"), and when
 * AgentPier stops ("shutdown"). `live.onHandBack({ device, reason, callers })` then
 * lets the waiting agents and sessions continue; nobody is told on "removed" and
 * "shutdown", and after "reset" they are told when the reset is over, and that the
 * device was reset (DeviceLiveView#afterReset).
 */
export class DeviceTakeover {
  constructor(stream) {
    this.stream = stream;
    this.live = stream.live;
    this.holder = null;
    this.handle = null;
    this.warning = false;
    this.warnTimer = null;
    this.grace = null;
    this.renewedAt = 0;
    this.inputs = 0;
  }
  snapshot() {
    return this.holder
      ? { holder: this.holder, warning: this.warning, expiresAt: this.handle.until }
      : null;
  }
  /**
   * Takes the lease for login session `holder`; `move` takes it from the owner's
   * other login session. Throws DEVICE_NOT_RUNNING (a stopped device is started
   * first) and DEVICE_LEASE_HELD.
   */
  take(holder, { move = false } = {}) {
    if (this.stream.status() !== "live") throw refusal("DEVICE_NOT_RUNNING");
    if (this.holder && this.holder !== holder && !move)
      throw refusal("DEVICE_LEASE_HELD");
    if (this.holder === holder) return this.touch(true);
    const { timers, devices } = this.live;
    const handle = devices.hold(this.stream.id, {
      ms: this.live.leaseMs,
      by: "owner",
      // "replaced" is the move this very call makes.
      onEnd: (reason, waiting) => {
        if (this.handle === handle && reason !== "replaced") this.ended(reason, waiting);
      },
    });
    this.handle = handle;
    this.holder = holder;
    this.renewedAt = this.live.now();
    this.warning = false;
    timers.clearTimeout(this.grace);
    this.grace = null;
    this.armWarning();
    this.stream.set();
  }
  armWarning() {
    const { timers, now, warnMs: before } = this.live;
    timers.clearTimeout(this.warnTimer);
    const handle = this.handle;
    this.warnTimer = timers.setTimeout(
      () => {
        if (this.handle !== handle || this.warning) return;
        this.warning = true;
        this.stream.set();
      },
      Math.max(0, handle.until - before - now()),
    );
    this.warnTimer?.unref?.();
  }
  /** The holder did something: the lease is renewed, at most every `renewMs`. */
  touch(force = false) {
    const now = this.live.now();
    if (!force && !this.warning && now - this.renewedAt < this.live.renewMs) return;
    this.renewedAt = now;
    this.warning = false;
    this.handle.extend(this.live.leaseMs);
    this.armWarning();
    this.stream.set();
  }
  require(holder) {
    if (!this.holder || holder !== this.holder) throw refusal("DEVICE_NOT_HOLDER", 403);
  }
  /** The holder keeps the lease (the answer to its warning). */
  extend(holder) {
    this.require(holder);
    this.touch(true);
  }
  handBack(holder) {
    if (!this.holder || holder !== this.holder) return false;
    this.release("owner");
    return true;
  }
  release(reason) {
    this.handle?.release(reason);
  }
  // The hold ended, whoever ended it.
  ended(reason, waiting) {
    const { timers } = this.live;
    this.holder = null;
    this.handle = null;
    this.warning = false;
    timers.clearTimeout(this.warnTimer);
    timers.clearTimeout(this.grace);
    this.warnTimer = this.grace = null;
    this.stream.set();
    const device = this.stream.named();
    if (waiting.length && device && !["removed", "shutdown"].includes(reason)) {
      if (reason === "reset") this.live.afterReset(device, waiting);
      else this.live.announce({ device, reason, callers: waiting });
    }
    if (!this.stream.viewers.size && reason !== "shutdown") this.live.drop(this.stream);
  }
  /** The holder's views all closed: the lease waits `graceMs` for one to return. */
  viewsChanged(holders) {
    if (!this.holder) return;
    const { timers } = this.live;
    if (holders.has(this.holder)) {
      timers.clearTimeout(this.grace);
      this.grace = null;
    } else if (!this.grace) {
      this.grace = timers.setTimeout(() => this.release("left"), this.live.graceMs);
      this.grace?.unref?.();
    }
  }
  /**
   * One input of the holder (device-owner-input.js), through the device's queue.
   * Throws DEVICE_NOT_HOLDER (403), DEVICE_INPUT_INVALID (400),
   * DEVICE_TEXT_UNSUPPORTED (400), DEVICE_INPUT_DROPPED while `maxInputs` of the
   * owner's wait already, DEVICE_COMMAND_FAILED, and what the device service
   * throws (DEVICE_NOT_RUNNING, DEVICE_ADB_TIMEOUT). An input whose turn comes
   * after the lease ended or moved does not run.
   */
  async input(holder, command) {
    this.require(holder);
    const { shell, timeoutMs } = ownerInput(command, this.stream.screen);
    if (this.inputs >= this.live.maxInputs) throw refusal("DEVICE_INPUT_DROPPED");
    this.touch();
    this.inputs++;
    try {
      const answer = await this.live.devices.adb(this.stream.id, ["shell", shell], {
        caller: { ...ownerCaller, admit: () => this.require(holder) },
        start: false,
        timeoutMs,
        maxBytes: 16384,
      });
      if (answer.code !== 0) throw commandFailed(answer);
    } finally {
      this.inputs--;
      // What the input changed should show without waiting for the next frame slot.
      this.stream.woken();
    }
  }
}
