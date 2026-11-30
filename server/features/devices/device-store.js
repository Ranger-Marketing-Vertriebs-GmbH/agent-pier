import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { readJSON, writePrivate } from "../../lib/storage.js";
import { avdImage, isDeviceId, listAvds, unknownImage } from "./avd-files.js";

/*
 * The device records, in `<data>/devices/devices.json` (`{ version: 1, devices }`),
 * a feature-owned file that is not part of a backup. A record is
 *
 *   { id, name, source, creator: { kind, id, name }, image, provisioned,
 *     createdAt, lastUsedAt, resetAt }
 *
 * and holds no runtime state: whether a device runs is the service's knowledge
 * (device-service.js). `image` is the system image the device was made with or last
 * reset to; `provisioned` says that its first-boot steps ran. Such a record has no
 * `kind` and is read as an emulator.
 *
 * A phone that a device bridge offers and the owner added (`addPhone`) is
 *
 *   { id, name, source: "bridge", kind: "phone", platform: "android",
 *     bridge: { id, identity }, model, creator: { kind: "owner", ... },
 *     image: null, provisioned: true, createdAt, lastUsedAt, resetAt: null }
 *
 * `bridge.id` is the bridge's id (`b-<12 hex>`) and `bridge.identity` what the
 * phone calls itself there (`ro.serialno`), never the adb serial it is reached by:
 * that changes with Wi-Fi adb. A phone has no image, is never provisioned and is
 * added once per bridge. Its id is from the same `d-<12 hex>` space.
 *
 * An iOS Simulator of a paired Mac (`addSimulator`) is
 *
 *   { id, name, source: "simulator", kind: "simulator", platform: "ios",
 *     bridge: { id, identity }, owned, model, runtime, creator, image: null,
 *     provisioned: true, createdAt, lastUsedAt, resetAt }
 *
 * `bridge.identity` is the simulator's UDID there; it is null for a moment while
 * AgentPier creates one, until the bridge names it (`patch(id, { bridge })`).
 * `owned` is true only for a simulator AgentPier created: only such a one is
 * erased, deleted or stopped when idle. One that was found on the Mac is added for
 * use only. `model` is its device type and `runtime` its iOS runtime, as the Mac
 * names them. Every record without `platform` is Android.
 *
 * An iPhone plugged into a paired Mac, as the owner added it (`addIphone`), is
 *
 *   { id, name, source: "iphone", kind: "phone", platform: "ios",
 *     bridge: { id, identity }, owned: false, model, os, creator: { kind: "owner",
 *     ... }, image: null, provisioned: true, createdAt, lastUsedAt, resetAt: null }
 *
 * `bridge.identity` is its hardware UDID. It is the owner's own phone: never owned,
 * created, erased or deleted by AgentPier, only forgotten. `model` is its
 * marketing name and `os` its iOS version when it was added.
 *
 * A file that cannot be read as that (cut off, hand-edited, with records that are
 * none) is never simply replaced: every device is a folder of several gigabytes
 * that only its record makes visible and deletable. The file is first kept aside as
 * `devices.json.damaged-<time>`, and every device folder below `<data>/devices/avd`
 * that has no record left gets one again: named "Recovered device <n>", created by
 * the owner, on the image its `config.ini` names ("unknown" when it names none; a
 * reset moves such a device to the pinned image). A missing file is no damage.
 *
 * A well-formed record (an id, a name, a source, a creator) of a source this version
 * does not know, written by a later one (the iOS Simulator's), is no damage either:
 * it is kept aside, written back unchanged with every rewrite, and nothing else sees
 * it, so a downgrade loses no device. Only its id stays taken.
 */
const creators = ["owner", "agent", "session"];
const changeable = ["name", "image", "provisioned", "lastUsedAt", "resetAt"];
const refusal = (code, status) => Object.assign(Error(code), { code, status });
const text = (value) => typeof value === "string" && value.length > 0;

/** The name as stored: trimmed, 1 to 40 characters, no control characters. */
export function deviceName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || [...name].length > 40 || /[\u0000-\u001f\u007f-\u009f]/.test(name))
    throw refusal("DEVICE_NAME_INVALID", 400);
  return name;
}

const bridgeId = (value) => typeof value === "string" && /^b-[0-9a-f]{12}$/.test(value);
const identity = (value) => text(value) && value.length <= 100;
// What only a phone of a bridge has; any other record needs its image.
const phoneShape = (record) =>
  record.kind === "phone" &&
  bridgeId(record.bridge?.id) &&
  identity(record.bridge.identity);

// What only a simulator of a bridge has; its udid is null while it is created.
const simulatorShape = (record) =>
  record.kind === "simulator" &&
  record.platform === "ios" &&
  bridgeId(record.bridge?.id) &&
  (record.bridge.identity === null || identity(record.bridge.identity)) &&
  typeof record.owned === "boolean";
// What only an iPhone of a bridge has.
const iphoneShape = (record) =>
  phoneShape(record) && record.platform === "ios" && record.owned === false;
// What each source this version knows needs beyond the basic fields.
const sources = {
  emulator: (record) => text(record.image),
  bridge: (record) => phoneShape(record) && (record.platform ?? "android") === "android",
  simulator: simulatorShape,
  iphone: iphoneShape,
};

const wellFormed = (record) =>
  isDeviceId(record?.id) &&
  text(record.name) &&
  text(record.source) &&
  creators.includes(record.creator?.kind);
const known = (record) => Object.hasOwn(sources, record.source);
const valid = (record) =>
  wellFormed(record) && known(record) && sources[record.source](record);
// A record of a later version's source: kept as it is, never read.
const later = (record) => wellFormed(record) && !known(record);
const short = (value, length) =>
  typeof value === "string" ? value.slice(0, length) : "";
const creatorOf = (creator) => ({
  kind: creator.kind,
  id: text(creator.id) ? creator.id : creator.kind,
  name: text(creator.name) ? creator.name : "",
});

// Copies the damaged `file` to `target`, for the owner only; never over another.
function copyAside(file, target) {
  fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, 0o600);
}

export class DeviceStore {
  /**
   * `write(file, value)` writes the file atomically, `keepAside(file, target)`
   * copies a damaged file and `log(line)` hears of it; tests replace them.
   */
  constructor({
    dataDir,
    now = Date.now,
    write = writePrivate,
    keepAside = copyAside,
    log = console.warn,
  }) {
    Object.assign(this, { now, write, keepAside, log });
    this.file = path.join(dataDir, "devices", "devices.json");
    this.avd = path.join(dataDir, "devices", "avd");
    // A damaged file that is not kept aside yet: nothing is written over it.
    this.damaged = false;
    let stored = null;
    try {
      stored = readJSON(this.file, null);
    } catch {
      this.damaged = true;
    }
    const listed = Array.isArray(stored?.devices) ? stored.devices : null;
    this.devices = (listed ?? []).filter(valid);
    // The records of sources this version does not know, written back as they are.
    this.later = (listed ?? []).filter(later);
    if (this.later.length)
      this.log(
        `Android devices: devices.json holds ${this.later.length} record(s) of a kind this version does not know; they are kept unchanged and not shown.`,
      );
    if (!listed && fs.existsSync(this.file)) this.damaged = true;
    const kept = this.devices.length + this.later.length;
    if (this.damaged || kept !== (listed?.length ?? 0)) this.#recover();
  }
  #stored(devices) {
    return { version: 1, devices: [...devices, ...this.later] };
  }
  #aside() {
    for (let time = this.now(); ; time++) {
      const target = `${this.file}.damaged-${time}`;
      try {
        this.keepAside(this.file, target);
        this.damaged = false;
        return path.basename(target);
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
    }
  }
  // What is left of a damaged file, and a record for every device folder without one.
  #recover() {
    this.damaged = true;
    const paths = { avd: this.avd };
    const known = new Set([...this.devices, ...this.later].map((device) => device.id));
    const devices = [...this.devices];
    let number = 0;
    for (const id of listAvds(paths)) {
      if (known.has(id)) continue;
      let name;
      do name = `Recovered device ${++number}`;
      while (devices.some((device) => device.name.toLowerCase() === name.toLowerCase()));
      devices.push({
        id,
        name,
        source: "emulator",
        creator: { kind: "owner", id: "owner", name: "" },
        image: avdImage(paths, id) ?? unknownImage,
        // Its first-boot steps run again; they change nothing when they ran before.
        provisioned: false,
        createdAt: this.now(),
        lastUsedAt: null,
        resetAt: null,
      });
    }
    const found = devices.length - this.devices.length;
    this.devices = devices;
    let kept = null;
    try {
      kept = this.#aside();
      this.write(this.file, this.#stored(devices));
    } catch {
      // Told below; while the copy is missing, every later write tries it again.
    }
    this.log(
      `Android devices: devices.json was damaged and ${
        kept ? `is kept as ${kept}` : "could not be kept aside (nothing overwrites it)"
      }; ${found} device(s) were recovered from their folders.`,
    );
  }
  // The file is written first: a failed write changes nothing in memory either.
  #save(devices) {
    if (this.damaged) this.#aside();
    this.write(this.file, this.#stored(devices));
    this.devices = devices;
  }
  #taken(name, except) {
    const key = name.toLowerCase();
    return this.devices.some(
      (device) => device.id !== except && device.name.toLowerCase() === key,
    );
  }
  list() {
    return this.devices.map((device) => structuredClone(device));
  }
  /** The record of `id`. Throws DEVICE_NOT_FOUND (404). */
  get(id) {
    const found = this.devices.find((device) => device.id === id);
    if (!found) throw refusal("DEVICE_NOT_FOUND", 404);
    return structuredClone(found);
  }
  #id() {
    let id;
    do id = `d-${randomBytes(6).toString("hex")}`;
    while ([...this.devices, ...this.later].some((device) => device.id === id));
    return id;
  }
  /**
   * Adds a device and returns its record. Throws DEVICE_NAME_INVALID (400) or
   * DEVICE_NAME_TAKEN (409, names are unique without regard to case).
   */
  add({ name, creator, image, source = "emulator" }) {
    const stored = deviceName(name);
    if (this.#taken(stored)) throw refusal("DEVICE_NAME_TAKEN", 409);
    if (!creators.includes(creator?.kind) || !text(image) || !text(source))
      throw TypeError("A device needs a creator, an image and a source.");
    const record = {
      id: this.#id(),
      name: stored,
      source,
      creator: creatorOf(creator),
      image,
      provisioned: false,
      createdAt: this.now(),
      lastUsedAt: null,
      resetAt: null,
    };
    this.#save([...this.devices, record]);
    return structuredClone(record);
  }
  /**
   * `base` (a phone's model) as a name no device has: control characters out,
   * at most 40 characters, and " 2", " 3", ... while another device has it.
   */
  freeName(base) {
    const clean =
      String(base ?? "")
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
        .replace(/\s+/g, " ")
        .trim() || "Phone";
    const cut = (text, room) => [...text].slice(0, room).join("").trim();
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? "" : ` ${n}`;
      const name = `${cut(clean, 40 - suffix.length)}${suffix}`;
      if (!this.#taken(name)) return name;
    }
  }
  /**
   * Adds the phone `identity` of bridge `bridgeId` for the owner and returns its
   * record. Throws DEVICE_NAME_INVALID (400), DEVICE_NAME_TAKEN (409) or
   * DEVICE_BRIDGE_PHONE_ADDED (409) when that bridge's phone has a record already.
   */
  addPhone({ name, bridgeId: bridge, identity: phone, model = "" }) {
    const stored = deviceName(name);
    if (!bridgeId(bridge) || !identity(phone))
      throw TypeError("A phone needs its bridge's id and its identity there.");
    if (this.phoneOf(bridge, phone)) throw refusal("DEVICE_BRIDGE_PHONE_ADDED", 409);
    if (this.#taken(stored)) throw refusal("DEVICE_NAME_TAKEN", 409);
    const record = {
      id: this.#id(),
      name: stored,
      source: "bridge",
      kind: "phone",
      platform: "android",
      bridge: { id: bridge, identity: phone },
      model: typeof model === "string" ? model.slice(0, 100) : "",
      creator: { kind: "owner", id: "owner", name: "" },
      image: null,
      provisioned: true,
      createdAt: this.now(),
      lastUsedAt: null,
      resetAt: null,
    };
    this.#save([...this.devices, record]);
    return structuredClone(record);
  }
  /** The record of the phone `identity` of bridge `bridgeId`, or null. */
  phoneOf(bridge, phone) {
    const found = this.devices.find(
      (device) =>
        device.source === "bridge" &&
        device.bridge.id === bridge &&
        device.bridge.identity === phone,
    );
    return found ? structuredClone(found) : null;
  }
  /**
   * Adds the iOS Simulator `udid` of bridge `bridgeId` and returns its record:
   * one the owner found there (`owned: false`), or one AgentPier creates (`owned:
   * true`, `udid` null until the bridge names it). Throws DEVICE_NAME_INVALID
   * (400), DEVICE_NAME_TAKEN (409) or DEVICE_BRIDGE_SIMULATOR_ADDED (409) when that
   * bridge's simulator has a record already.
   */
  addSimulator({
    name,
    creator,
    bridgeId: bridge,
    udid,
    model = "",
    runtime = "",
    owned,
  }) {
    const stored = deviceName(name);
    if (
      !bridgeId(bridge) ||
      !(udid === null || identity(udid)) ||
      typeof owned !== "boolean" ||
      !creators.includes(creator?.kind)
    )
      throw TypeError(
        "A simulator needs its bridge, its udid there, owned and a creator.",
      );
    if (udid !== null && this.simulatorOf(bridge, udid))
      throw refusal("DEVICE_BRIDGE_SIMULATOR_ADDED", 409);
    if (this.#taken(stored)) throw refusal("DEVICE_NAME_TAKEN", 409);
    const record = {
      id: this.#id(),
      name: stored,
      source: "simulator",
      kind: "simulator",
      platform: "ios",
      bridge: { id: bridge, identity: udid },
      owned,
      model: short(model, 200),
      runtime: short(runtime, 200),
      creator: creatorOf(creator),
      image: null,
      provisioned: true,
      createdAt: this.now(),
      lastUsedAt: null,
      resetAt: null,
    };
    this.#save([...this.devices, record]);
    return structuredClone(record);
  }
  /** The record of the simulator `udid` of bridge `bridgeId`, or null. */
  simulatorOf(bridge, udid) {
    const found = this.devices.find(
      (device) =>
        device.source === "simulator" &&
        device.bridge.id === bridge &&
        device.bridge.identity === udid,
    );
    return found ? structuredClone(found) : null;
  }
  /**
   * Adds the iPhone `udid` plugged into the Mac of bridge `bridgeId` for the owner
   * and returns its record (use only: `owned` false). Throws DEVICE_NAME_INVALID
   * (400), DEVICE_NAME_TAKEN (409) or DEVICE_BRIDGE_IPHONE_ADDED (409) when that
   * bridge's iPhone has a record already.
   */
  addIphone({
    name,
    creator = { kind: "owner" },
    bridgeId: bridge,
    udid,
    model = "",
    os = "",
  }) {
    const stored = deviceName(name);
    if (!bridgeId(bridge) || !identity(udid) || !creators.includes(creator?.kind))
      throw TypeError("An iPhone needs its bridge, its udid there and a creator.");
    if (this.iphoneOf(bridge, udid)) throw refusal("DEVICE_BRIDGE_IPHONE_ADDED", 409);
    if (this.#taken(stored)) throw refusal("DEVICE_NAME_TAKEN", 409);
    const record = {
      id: this.#id(),
      name: stored,
      source: "iphone",
      kind: "phone",
      platform: "ios",
      bridge: { id: bridge, identity: udid },
      owned: false,
      model: short(model, 100),
      os: short(os, 20),
      creator: creatorOf(creator),
      image: null,
      provisioned: true,
      createdAt: this.now(),
      lastUsedAt: null,
      resetAt: null,
    };
    this.#save([...this.devices, record]);
    return structuredClone(record);
  }
  /** The record of the iPhone `udid` of bridge `bridgeId`, or null. */
  iphoneOf(bridge, udid) {
    const found = this.devices.find(
      (device) =>
        device.source === "iphone" &&
        device.bridge.id === bridge &&
        device.bridge.identity === udid,
    );
    return found ? structuredClone(found) : null;
  }
  /**
   * The records of every device of bridge `bridgeId`: its phones, iPhones and
   * simulators. Like phonesOf, for one by one through the device service.
   */
  onBridge(bridge) {
    return this.devices
      .filter((device) => device.bridge && device.bridge.id === bridge)
      .map((device) => structuredClone(device));
  }
  /**
   * The records of every phone of bridge `bridgeId`. They go one by one through the
   * device service (DeviceRegistry#forgetBridge), never all at once here.
   */
  phonesOf(bridge) {
    return this.devices
      .filter((device) => device.source === "bridge" && device.bridge.id === bridge)
      .map((device) => structuredClone(device));
  }
  /**
   * Changes `name`, `image`, `provisioned`, `lastUsedAt` or `resetAt` of a device,
   * and `bridge` of a simulator: its udid, at the same bridge.
   */
  patch(id, changes) {
    const current = this.get(id);
    const next = { ...current };
    for (const [key, value] of Object.entries(changes)) {
      if (key === "bridge") {
        if (current.kind !== "simulator" || value?.id !== current.bridge.id)
          throw TypeError("Only a simulator's udid changes, at the same bridge.");
        next.bridge = { id: value.id, identity: value.identity };
        if (!valid(next)) throw TypeError("A simulator's udid is 1 to 100 characters.");
        const holder = next.bridge.identity && this.simulatorOf(value.id, value.identity);
        if (holder && holder.id !== id)
          throw refusal("DEVICE_BRIDGE_SIMULATOR_ADDED", 409);
        continue;
      }
      if (!changeable.includes(key)) throw TypeError(`A device has no ${key} to change.`);
      next[key] = key === "name" ? deviceName(value) : value;
    }
    if (next.name !== current.name && this.#taken(next.name, id))
      throw refusal("DEVICE_NAME_TAKEN", 409);
    this.#save(this.devices.map((device) => (device.id === id ? next : device)));
    return structuredClone(next);
  }
  /** Removes the record of `id`. Throws DEVICE_NOT_FOUND (404). */
  remove(id) {
    this.get(id);
    this.#save(this.devices.filter((device) => device.id !== id));
  }
}
