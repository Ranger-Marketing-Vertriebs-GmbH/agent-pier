import { isIosRuntime } from "./xcode.js";

/*
 * The iOS Simulators a device bridge finds on its Mac, as `{ t: "simulators", list }`
 * tells AgentPier (bridge-simulators.js keeps them):
 *
 *   { udid, name, state: "booted" | "shutdown" | "booting" | "shutting-down",
 *     available, runtime: { id, name }, deviceType: { id, name }, created }
 *
 * - It polls `simctl list -j` (devices and runtimes in one call) every `pollMs`
 *   (5 s) while started, and at once on `refresh()`, which the bridge's own
 *   operations call. `onList(answer)` hears every answer (ios.js reads the
 *   runtimes from it). A simulator in the created list (created.js) that simctl no
 *   longer lists in two answers in a row is taken out of it. Watching CoreSimulator's folder was rejected: polling is
 *   simpler and costs about 100 ms of CPU per poll.
 * - Only iOS runtimes, at most 64 simulators. `available` is false when simctl
 *   says the simulator cannot run (its runtime is gone or unavailable).
 *   `created`: the bridge made it (created.js), so it may erase and delete it.
 * - `onChange(list)` hears a changed list, at most every `sendMs` (500 ms) from a
 *   timed poll; a change within that time is sent when it is over, as the latest
 *   list. A change `refresh()` finds is heard at once: the bridge's own operations
 *   refresh before they answer, so AgentPier has the list that follows a create or
 *   a boot before its answer, and a quick change back is never lost.
 * - A poll that fails keeps the last list; the failure is logged once until a
 *   poll works again.
 */
export const MAX_SIMULATORS = 64;
export const UDID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const STATES = {
  Booted: "booted",
  Shutdown: "shutdown",
  Booting: "booting",
  "Shutting Down": "shutting-down",
};

// "com.apple.CoreSimulator.SimRuntime.iOS-26-5" -> "iOS 26.5".
const runtimeName = (id) =>
  /SimRuntime\.iOS-([\d-]+)$/.exec(id)?.[1]?.split("-").join(".").replace(/^/, "iOS ") ??
  id;
// "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro" -> "iPhone 17 Pro".
const typeName = (id) =>
  String(id)
    .replace(/^com\.apple\.CoreSimulator\.SimDeviceType\./, "")
    .replace(/-/g, " ");

/** The list of `simctl list -j devices` and `-j runtimes` answers. */
export function simulatorsOf(devices, runtimes, created) {
  const known = new Map();
  const types = new Map();
  for (const runtime of Array.isArray(runtimes?.runtimes) ? runtimes.runtimes : []) {
    if (typeof runtime?.identifier !== "string") continue;
    known.set(runtime.identifier, runtime);
    for (const type of Array.isArray(runtime.supportedDeviceTypes)
      ? runtime.supportedDeviceTypes
      : [])
      if (typeof type?.identifier === "string" && typeof type.name === "string")
        types.set(type.identifier, type.name);
  }
  const list = [];
  const seen = new Set();
  const groups =
    devices?.devices && typeof devices.devices === "object" ? devices.devices : {};
  for (const [runtimeId, entries] of Object.entries(groups)) {
    const runtime = known.get(runtimeId);
    if (!(runtime ? isIosRuntime(runtime) : isIosRuntime({ identifier: runtimeId })))
      continue;
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (list.length >= MAX_SIMULATORS) return list;
      const state = STATES[entry?.state];
      if (
        !state ||
        typeof entry.udid !== "string" ||
        !UDID.test(entry.udid) ||
        typeof entry.name !== "string" ||
        typeof entry.deviceTypeIdentifier !== "string"
      )
        continue;
      // One udid is one simulator: the first entry of it counts.
      if (seen.has(entry.udid)) continue;
      seen.add(entry.udid);
      list.push({
        udid: entry.udid,
        name: entry.name.slice(0, 100),
        state,
        available: entry.isAvailable === true && runtime?.isAvailable === true,
        runtime: { id: runtimeId, name: String(runtime?.name ?? runtimeName(runtimeId)) },
        deviceType: {
          id: entry.deviceTypeIdentifier,
          name:
            types.get(entry.deviceTypeIdentifier) ?? typeName(entry.deviceTypeIdentifier),
        },
        created: created?.has(entry.udid) === true,
      });
    }
  }
  return list;
}

export class SimulatorTracker {
  #list = [];
  #sentText = null;
  #lastSent = -Infinity;
  #pending = null;
  #poll = null;
  #running = null;
  #again = false;
  // A refresh() asked since the last read began: the next read sends at once.
  #urgent = false;
  #started = false;
  #failing = false;
  #missing = new Set();

  constructor({
    simctl,
    created = null,
    onChange = () => {},
    onList = () => {},
    timers = globalThis,
    now = Date.now,
    pollMs = 5000,
    sendMs = 500,
    log = () => {},
  }) {
    Object.assign(this, {
      simctl,
      created,
      onChange,
      onList,
      timers,
      now,
      pollMs,
      sendMs,
      log,
    });
  }

  /** Starts polling (reads at once); resolves the list. */
  start() {
    this.#started = true;
    return this.refresh().catch(() => this.#list);
  }

  stop() {
    this.#started = false;
    this.timers.clearTimeout(this.#poll);
    this.timers.clearTimeout(this.#pending);
    this.#poll = this.#pending = null;
  }

  /** The simulators as last read. */
  list() {
    return this.#list;
  }

  /** The simulator `udid` as last read, or null. */
  get(udid) {
    return this.#list.find((entry) => entry.udid === udid) ?? null;
  }

  /**
   * Reads the simulators now (after a poll under way) and sends a change at once;
   * resolves the list.
   */
  refresh() {
    this.#urgent = true;
    return this.#refresh();
  }

  #refresh() {
    if (this.#running) {
      this.#again = true;
      return this.#running.then(() =>
        this.#running ? this.#running.then(() => this.#list) : this.#list,
      );
    }
    this.timers.clearTimeout(this.#poll);
    this.#poll = null;
    // A read begun before the refresh may miss its change: the urgent one is this.
    const urgent = this.#urgent;
    this.#urgent = false;
    this.#running = this.#read(urgent).finally(() => {
      this.#running = null;
      if (this.#again) {
        this.#again = false;
        this.#refresh().catch(() => {});
      } else this.#schedule();
    });
    return this.#running.then(() => this.#list);
  }

  #schedule() {
    if (!this.#started || this.#poll) return;
    this.#poll = this.timers.setTimeout(() => {
      this.#poll = null;
      this.#refresh().catch(() => {});
    }, this.pollMs);
    this.#poll?.unref?.();
  }

  async #read(urgent) {
    try {
      const answer = await this.simctl.json(["list", "-j"]);
      this.#prune(answer);
      this.#list = simulatorsOf(answer, answer, this.created);
      this.#failing = false;
      try {
        this.onList(answer);
      } catch {}
    } catch (error) {
      if (!this.#failing)
        this.log(`Could not list the iOS Simulators (${error?.code || "error"}).`);
      this.#failing = true;
      return;
    }
    this.#changed(urgent);
  }

  // Simulators the bridge created that are gone (deleted in Xcode) leave its list.
  #prune(answer) {
    if (typeof this.created?.list !== "function") return;
    const groups = answer?.devices;
    if (!groups || typeof groups !== "object") return;
    const present = new Set();
    for (const entries of Object.values(groups))
      for (const entry of Array.isArray(entries) ? entries : [])
        if (typeof entry?.udid === "string") present.add(entry.udid);
    // Missing from two answers in a row: one odd answer (CoreSimulator restarting)
    // does not make the bridge forget a simulator it may delete.
    const missing = new Set();
    for (const udid of this.created.list()) {
      if (present.has(udid)) continue;
      if (!this.#missing.has(udid)) {
        missing.add(udid);
        continue;
      }
      this.created.remove(udid);
      this.log(`A simulator this bridge created is gone (${udid}).`);
    }
    this.#missing = missing;
  }

  #changed(urgent) {
    if (!this.#started) return;
    if (urgent && this.#pending) {
      this.timers.clearTimeout(this.#pending);
      this.#pending = null;
    }
    if (this.#pending) return;
    if (JSON.stringify(this.#list) === this.#sentText) return;
    const wait = urgent ? 0 : Math.max(0, this.#lastSent + this.sendMs - this.now());
    const send = () => {
      this.#pending = null;
      const text = JSON.stringify(this.#list);
      if (!this.#started || text === this.#sentText) return;
      this.#sentText = text;
      this.#lastSent = this.now();
      try {
        this.onChange(this.#list);
      } catch {}
    };
    if (wait === 0) return send();
    this.#pending = this.timers.setTimeout(send, wait);
    this.#pending?.unref?.();
  }
}
