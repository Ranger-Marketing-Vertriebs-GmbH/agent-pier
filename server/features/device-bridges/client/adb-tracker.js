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
 * - `transport` is `usb` when adb names a USB path, else `wifi`. Emulators on the
 *   bridge computer (`emulator-<n>`) are left out: AgentPier's emulators run on
 *   its own host.
 *
 * Changes are reported at most once per `throttleMs` (500 ms). When the server's
 * connection ends (it restarted), the tracker connects again after `retryMs`.
 */
import { readMessages } from "./adb-wire.js";

const SERIAL = /^[\w.:-]{1,100}$/;
const WIFI =
  /^(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}$|^\[[0-9a-f:]+\]:\d{1,5}$|\._adb(?:-tls-connect)?\._tcp/i;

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
      wifi: WIFI.test(serial),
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
  }) {
    Object.assign(this, { open, exec, onChange, log, timers, throttleMs, retryMs });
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
    for (const entry of transports)
      if (entry.state === "device" && !this.identities.has(entry.serial))
        this.#ask(entry.serial);
    this.#changed();
  }

  async #ask(serial) {
    if (this.asking.has(serial)) return;
    this.asking.add(serial);
    try {
      const answer = await this.exec(serial, ["shell", "getprop"]);
      const props = parseProps(answer?.stdout);
      const identity = props["ro.serialno"];
      if (
        answer?.code === 0 &&
        identity &&
        identity.length <= 90 &&
        SERIAL.test(identity)
      ) {
        if (this.transports.some((entry) => entry.serial === serial))
          this.identities.set(serial, {
            identity,
            model: short(props["ro.product.model"]),
            manufacturer: short(props["ro.product.manufacturer"]),
            android: short(props["ro.build.version.release"], 20),
            sdk: Number.parseInt(props["ro.build.version.sdk"], 10) || null,
          });
      } else this.log(`Could not tell which phone ${serial} is.`);
    } catch {
      // Asked again with the next change of the list.
    } finally {
      this.asking.delete(serial);
      this.#changed();
    }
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
      phone.serials.push({
        serial: entry.serial,
        transport: entry.usb || !entry.wifi ? "usb" : "wifi",
        state: entry.state,
      });
      if ((rank[entry.state] ?? 3) < (rank[phone.state] ?? 3)) phone.state = entry.state;
      phones.set(identity, phone);
    }
    return [...phones.values()].sort((a, b) => a.identity.localeCompare(b.identity));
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
