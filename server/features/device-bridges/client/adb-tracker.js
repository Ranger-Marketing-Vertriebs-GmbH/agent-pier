/*
 * The phones the device bridge's adb server sees (`host:track-devices-l`), as the
 * bridge reports them to AgentPier: `{ t: "phones", list }` with one entry per
 * phone,
 *
 *   { identity, state, serials: [{ serial, transport, state }], model,
 *     manufacturer, android, sdk }
 *
 * - `identity` is the phone's `ro.serialno`, read once per transport serial with
 *   `getprop` and kept until that serial goes away. Wi-Fi adb gives a phone a new
 *   serial (`ip:port`, an mDNS name) on every connection; its identity stays. One
 *   phone on USB and over Wi-Fi at once is one entry with two serials.
 * - A phone that has not allowed USB debugging for this bridge cannot be asked: it
 *   is `serial:<transport serial>` with state `unauthorized`, unless its identity
 *   is still known from before on that serial.
 * - `state` is `device` when any serial is, else `unauthorized` or `offline`.
 * - An identity read that fails is tried again (1, 2, 4, 8 s) while the transport
 *   is ready; after five failures, or at once for a blank serial number, the phone
 *   is `serial:<transport serial>` with state `unidentified`. Two phones of one
 *   transport that report the same serial number are one entry with state
 *   `ambiguous`: neither can be told apart, so neither is offered.
 * - `transport` is `usb` when adb names a USB path (`usb:`), else `wifi`. Emulators on the
 *   bridge computer (`emulator-<n>`) are left out: AgentPier's emulators run on
 *   its own host.
 *
 * Changes are reported at most once per `throttleMs` (500 ms). When the server's
 * connection ends (it restarted), the tracker connects again after `retryMs`.
 */
import { readMessages } from "./adb-wire.js";

const SERIAL = /^[\w.:-]{1,100}$/;

/** The transports of one `host:track-devices-l` message: `[{ serial, state, usb }]`. */
export function parseListing(body) {
  return body
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([serial, state]) => serial && state && SERIAL.test(serial))
    .map(([serial, state, ...fields]) => ({
      serial,
      state,
      usb: fields.some((field) => field.startsWith("usb:")),
    }))
    .filter((entry) => !entry.serial.startsWith("emulator-"));
}

/** `[ro.key]: [value]` lines of `getprop` as an object. */
export function parseProps(text) {
  const props = {};
  for (const [, key, value] of String(text).matchAll(/^\[([\w.]+)\]: \[(.*)\]$/gm))
    props[key] = value;
  return props;
}

const short = (value, length = 60) =>
  typeof value === "string" ? value.slice(0, length) : "";
const rank = { device: 0, unauthorized: 1, offline: 2 };

export class PhoneTracker {
  /**
   * - `open(requests)`: a connection to the bridge's adb server (AdbServer#open).
   * - `exec(serial, args)`: `adb -s <serial> <args>` -> `{ code, stdout }`.
   * - `onChange(list)`: the phones changed.
   */
  constructor({
    open,
    exec,
    onChange = () => {},
    log = () => {},
    timers = globalThis,
    throttleMs = 500,
    retryMs = 1000,
    identityRetryMs = 1000,
    identityTries = 5,
  }) {
    Object.assign(this, { open, exec, onChange, log, timers, throttleMs, retryMs });
    Object.assign(this, { identityRetryMs, identityTries });
    // Transport serial -> failed identity reads, and the timer of the next one.
    this.tries = new Map();
    this.waits = new Map();
    this.transports = [];
    // Transport serial -> { identity, model, manufacturer, android, sdk }.
    this.identities = new Map();
    this.asking = new Set();
    this.socket = null;
    this.stopped = true;
    this.retry = null;
    this.pending = null;
    this.lastSent = 0;
    this.lastText = null;
  }

  start() {
    this.stopped = false;
    this.#connect();
  }

  stop() {
    this.stopped = true;
    this.timers.clearTimeout(this.retry);
    this.timers.clearTimeout(this.pending);
    for (const timer of this.waits.values()) this.timers.clearTimeout(timer);
    this.waits.clear();
    this.socket?.destroy();
    this.socket = null;
  }

  async #connect() {
    if (this.stopped) return;
    let socket;
    try {
      socket = await this.open(["host:track-devices-l"]);
    } catch {
      this.#later();
      return;
    }
    if (this.stopped) return socket.destroy();
    this.socket = socket;
    readMessages(socket, (body) => this.#listed(parseListing(body)));
    socket.once("close", () => {
      if (this.socket === socket) this.socket = null;
      this.#listed([]);
      this.#later();
    });
    socket.on("error", () => {});
  }

  #later() {
    if (this.stopped) return;
    this.timers.clearTimeout(this.retry);
    this.retry = this.timers.setTimeout(() => this.#connect(), this.retryMs);
  }

  #listed(transports) {
    this.transports = transports;
    const present = new Set(transports.map((entry) => entry.serial));
    for (const serial of this.identities.keys())
      if (!present.has(serial)) this.identities.delete(serial);
    for (const serial of [...this.tries.keys()])
      if (!present.has(serial)) {
        this.tries.delete(serial);
        this.timers.clearTimeout(this.waits.get(serial));
        this.waits.delete(serial);
      }
    for (const entry of transports)
      if (
        entry.state === "device" &&
        !this.identities.has(entry.serial) &&
        !this.waits.has(entry.serial) &&
        (this.tries.get(entry.serial) ?? 0) < this.identityTries
      )
        this.#ask(entry.serial);
    this.#changed();
  }

  // Reads who the phone on `serial` is; a read that fails is tried again with a
  // growing pause while the transport stays ready, and after `identityTries` the
  // phone is listed as unidentified. A blank or unusable serial number is final.
  async #ask(serial) {
    if (this.asking.has(serial)) return;
    this.asking.add(serial);
    let final = false;
    try {
      const answer = await this.exec(serial, ["shell", "getprop"]);
      const props = parseProps(answer?.stdout);
      const identity = props["ro.serialno"];
      const read = answer?.code === 0 && typeof identity === "string";
      if (read && identity.length <= 90 && SERIAL.test(identity)) {
        final = true;
        if (this.#present(serial))
          this.identities.set(serial, {
            identity,
            model: short(props["ro.product.model"]),
            manufacturer: short(props["ro.product.manufacturer"]),
            android: short(props["ro.build.version.release"], 20),
            sdk: Number.parseInt(props["ro.build.version.sdk"], 10) || null,
          });
      } else if (read) {
        final = true;
        this.#unidentified(serial, "its serial number is blank or unusable");
      }
    } catch {
      // Tried again below.
    } finally {
      this.asking.delete(serial);
      if (!final) this.#again(serial);
      this.#changed();
    }
  }

  #present(serial, state = null) {
    return this.transports.some(
      (entry) => entry.serial === serial && (!state || entry.state === state),
    );
  }

  #unidentified(serial, why) {
    if (!this.#present(serial)) return;
    this.log(`Could not tell which phone ${serial} is (${why}).`);
    this.identities.set(serial, { identity: `serial:${serial}`, unidentified: true });
  }

  #again(serial) {
    const tries = (this.tries.get(serial) ?? 0) + 1;
    this.tries.set(serial, tries);
    if (tries >= this.identityTries)
      return this.#unidentified(serial, "it did not answer");
    const timer = this.timers.setTimeout(
      () => {
        this.waits.delete(serial);
        if (
          !this.stopped &&
          this.#present(serial, "device") &&
          !this.identities.has(serial)
        )
          this.#ask(serial);
      },
      this.identityRetryMs * 2 ** (tries - 1),
    );
    this.waits.set(serial, timer);
  }

  /** The phones as the bridge reports them. */
  list() {
    const phones = new Map();
    for (const entry of this.transports) {
      const known = this.identities.get(entry.serial);
      if (!known && entry.state === "device") continue;
      const identity = known?.identity ?? `serial:${entry.serial}`;
      const phone = phones.get(identity) ?? {
        identity,
        state: entry.state,
        serials: [],
        model: known?.model ?? "",
        manufacturer: known?.manufacturer ?? "",
        android: known?.android ?? "",
        sdk: known?.sdk ?? null,
      };
      const transport = entry.usb ? "usb" : "wifi";
      // Two phones of one transport with one serial number (cheap phones share
      // one): which is which cannot be told, so neither is merged into the other.
      if (phone.serials.some((other) => other.transport === transport))
        phone.ambiguous = true;
      phone.serials.push({ serial: entry.serial, transport, state: entry.state });
      if ((rank[entry.state] ?? 3) < (rank[phone.state] ?? 3)) phone.state = entry.state;
      if (known?.unidentified && phone.state === "device") phone.unidentified = true;
      phones.set(identity, phone);
    }
    return [...phones.values()]
      .map(({ ambiguous, unidentified, ...phone }) => ({
        ...phone,
        state: ambiguous ? "ambiguous" : unidentified ? "unidentified" : phone.state,
      }))
      .sort((a, b) => a.identity.localeCompare(b.identity));
  }

  /** The state adb reports for transport `serial` now, or null. */
  stateOf(serial) {
    return this.transports.find((entry) => entry.serial === serial)?.state ?? null;
  }

  #changed() {
    const list = this.list();
    const text = JSON.stringify(list);
    if (text === this.lastText || this.pending) return;
    const wait = Math.max(0, this.lastSent + this.throttleMs - Date.now());
    this.pending = this.timers.setTimeout(() => {
      this.pending = null;
      const latest = this.list();
      const latestText = JSON.stringify(latest);
      if (latestText === this.lastText) return;
      this.lastText = latestText;
      this.lastSent = Date.now();
      try {
        this.onChange(latest);
      } catch {}
    }, wait);
  }
}
