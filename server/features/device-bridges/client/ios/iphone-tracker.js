import { isIphoneUdid } from "./devicectl.js";

/*
 * The real iPhones (and iPads) a device bridge finds on its Mac, as
 * `{ t: "iphones", list }` tells AgentPier:
 *
 *   { udid, name, model, os, transport: "usb" | "network" | null, state }
 *
 * - It polls `devicectl list devices` (about 50 ms) every `pollMs` (10 s) while
 *   started, and at once on `refresh()`, which the bridge calls after a failed
 *   iPhone operation. Polling was chosen over usbmuxd's Listen for simplicity.
 * - Only physical iOS devices with an iPhone UDID (devicectl.js), at most
 *   MAX_IPHONES, with typed fields only: never the serial number, the ECID, the
 *   CoreDevice identifier, the host names or the raw JSON. `name` is the phone's
 *   own name, `model` its marketing name.
 * - `state`, in this order: `disconnected` (devicectl lists it from an earlier
 *   pairing, but no cable or network reaches it now), `unpaired` (the phone has not
 *   trusted this Mac), `os-too-old` (below iOS MIN_IOS: CoreDevice's launch, files
 *   and disk image need 17), `developer-mode-off`, `preparing` (the developer disk
 *   image is not mounted yet), else `ready`. A CoreDevice tunnel that is not up
 *   alone is no step for the owner: devicectl brings it up when it targets the
 *   phone.
 *   Whether the Mac has a team to sign with is the capability's business
 *   (iphones.js), not the phone's.
 * - A connected phone without its disk image or tunnel (a network phone, one just
 *   plugged in) is targeted with `devicectl device info ddiServices`, which brings
 *   the tunnel up and mounts the image: once per connection, and again every
 *   WAKE_RETRY_MS (60 s) while it still needs it; the list is read again when that
 *   ends.
 * - The bound keeps the phones connected now before those the Mac only remembers.
 * - `onChange(list)` hears a changed list, at most every `sendMs` (500 ms) from a
 *   timed poll; one `refresh()` finds is heard at once. `onRead(ok)` hears every
 *   read, so the capability can say DEVICECTL_FAILED (`failing`: two reads in a
 *   row, or any before the first that worked). A read that fails keeps the last
 *   list; the failure is logged once until a read works again.
 */
export const MAX_IPHONES = 16;
export const MIN_IOS = 17;
export const IPHONE_STATES = Object.freeze([
  "ready",
  "unpaired",
  "developer-mode-off",
  "preparing",
  "os-too-old",
  "disconnected",
]);
const TRANSPORTS = { wired: "usb", localNetwork: "network" };
const DEVICE_TYPES = new Set(["iPhone", "iPad"]);
const WAKE_TIMEOUT_S = 60;
export const WAKE_RETRY_MS = 60_000;
export const FAILING_READS = 2;

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
const short = (value, length = 60) =>
  typeof value === "string" && value.trim()
    ? value.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, length)
    : null;
const dotted = (value) =>
  typeof value === "string" && /^\d{1,3}(?:\.\d{1,3}){0,3}$/.test(value) ? value : null;

/** The entry of one device of `devicectl list devices`, or null when it is no iPhone. */
export function iphoneOf(device) {
  const hardware = object(device?.hardwareProperties);
  const properties = object(device?.deviceProperties);
  const connection = object(device?.connectionProperties);
  if (
    hardware.reality !== "physical" ||
    hardware.platform !== "iOS" ||
    !DEVICE_TYPES.has(hardware.deviceType) ||
    !isIphoneUdid(hardware.udid)
  )
    return null;
  const os = dotted(properties.osVersionNumber);
  const transport = TRANSPORTS[connection.transportType] ?? null;
  let state = "ready";
  if (!transport) state = "disconnected";
  else if (connection.pairingState !== "paired") state = "unpaired";
  else if (os && Number.parseInt(os, 10) < MIN_IOS) state = "os-too-old";
  else if (properties.developerModeStatus !== "enabled") state = "developer-mode-off";
  else if (properties.ddiServicesAvailable !== true) state = "preparing";
  const model = short(hardware.marketingName) ?? short(hardware.productType, 40);
  return {
    udid: hardware.udid,
    name: short(properties.name) ?? model ?? hardware.deviceType,
    model,
    os,
    transport,
    state,
  };
}

/**
 * The bounded list of a `devicectl list devices` result, connected phones first,
 * and the phones to wake: connected, paired, set up, but without the disk image or
 * the CoreDevice tunnel.
 */
export function iphonesOf(result) {
  const all = [];
  const wake = [];
  const seen = new Set();
  for (const device of Array.isArray(result?.devices) ? result.devices : []) {
    const entry = iphoneOf(device);
    if (!entry || seen.has(entry.udid)) continue;
    seen.add(entry.udid);
    all.push(entry);
    if (
      entry.state === "preparing" ||
      (entry.state === "ready" && device.connectionProperties.tunnelState !== "connected")
    )
      wake.push(entry.udid);
  }
  // A Mac remembers every phone it was ever paired with: the ones plugged in now
  // are never cut by those.
  const list = [
    ...all.filter((entry) => entry.transport),
    ...all.filter((entry) => !entry.transport),
  ].slice(0, MAX_IPHONES);
  return { list, wake: wake.filter((udid) => list.some((entry) => entry.udid === udid)) };
}

export class IphoneTracker {
  #list = [];
  #poll = null;
  #pending = null;
  #running = null;
  #again = false;
  #urgent = false;
  #started = false;
  // Failed reads in a row, and whether one ever worked.
  #failures = 0;
  #readOnce = false;
  #sentText = null;
  #lastSent = -Infinity;
  // When each phone was last woken on its current connection.
  #woken = new Map();

  constructor({
    devicectl,
    onChange = () => {},
    onRead = () => {},
    timers = globalThis,
    now = Date.now,
    pollMs = 10_000,
    sendMs = 500,
    log = () => {},
  }) {
    Object.assign(this, {
      devicectl,
      onChange,
      onRead,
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
    return this.refresh();
  }

  stop() {
    this.#started = false;
    this.timers.clearTimeout(this.#poll);
    this.timers.clearTimeout(this.#pending);
    this.#poll = this.#pending = null;
  }

  /** The iPhones as last read. */
  list() {
    return this.#list;
  }

  /** The iPhone `udid` as last read, or null. */
  get(udid) {
    return this.#list.find((entry) => entry.udid === udid) ?? null;
  }

  /**
   * Whether devicectl fails: FAILING_READS reads in a row, or any before the first
   * that worked. One odd answer does not take every iPhone away.
   */
  get failing() {
    return this.#failures >= FAILING_READS || (!this.#readOnce && this.#failures > 0);
  }

  /** Reads the iPhones now (after a read under way) and sends a change at once. */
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
    let found;
    try {
      found = iphonesOf(await this.devicectl.json(["list", "devices"]));
    } catch (error) {
      if (this.#failures === 0)
        this.log(`Could not list the iPhones (${error?.code || "error"}).`);
      this.#failures++;
      this.#heard(false);
      return;
    }
    this.#failures = 0;
    this.#readOnce = true;
    this.#list = found.list;
    this.#wake(found);
    this.#heard(true);
    this.#changed(urgent);
  }

  #heard(ok) {
    try {
      this.onRead(ok);
    } catch {}
  }

  // Each phone without its disk image or tunnel is targeted with `devicectl device
  // info ddiServices`, which brings the tunnel up and mounts the image: once per
  // connection, and again every WAKE_RETRY_MS while it still needs it.
  #wake({ list, wake }) {
    if (!this.#started) return;
    for (const udid of this.#woken.keys())
      if (!list.some((entry) => entry.udid === udid && entry.transport))
        this.#woken.delete(udid);
    for (const udid of wake) {
      const last = this.#woken.get(udid);
      if (last !== undefined && this.now() - last < WAKE_RETRY_MS) continue;
      this.#woken.set(udid, this.now());
      this.devicectl
        .json(["device", "info", "ddiServices", "-d", udid], {
          timeoutS: WAKE_TIMEOUT_S,
        })
        .catch((error) =>
          this.log(`Could not prepare an iPhone for use (${error?.code || "error"}).`),
        )
        .finally(() => this.#started && this.refresh().catch(() => {}));
    }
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
