import { BridgeAdb } from "./bridge-adb.js";
import { deviceError } from "./device-source.js";

/*
 * The device source `bridge` (the contract is in device-source.js): the phones the
 * owner added from a paired device bridge (device-bridges/, AGENTPIER-515). A phone
 * is not started or stopped: it runs while it is there. Its record names the
 * bridge and the phone's identity there (`ro.serialno`); the adb serial it is
 * reached by comes from the bridge's latest list (BridgeHub#route: USB first, then
 * Wi-Fi), so a phone that moves from the cable to Wi-Fi keeps its id.
 *
 * Why a phone is not there (`availability`, and the `reason` of DEVICE_UNAVAILABLE):
 *   DEVICE_BRIDGE_UNPAIRED         its bridge was unpaired
 *   DEVICE_BRIDGE_OFFLINE          its bridge has no link (asleep, offline, stopped)
 *   DEVICE_BRIDGE_OUTDATED         the bridge speaks a protocol AgentPier no longer does
 *   DEVICE_BRIDGE_ADB_UNAVAILABLE  adb cannot run on the bridge (its hello's problem)
 *   DEVICE_PHONE_UNAUTHORIZED      the phone has not allowed USB debugging there
 *   DEVICE_PHONE_AMBIGUOUS         another phone there reports the same serial number
 *   DEVICE_PHONE_DISCONNECTED      the bridge does not see the phone
 *
 * Every change of a bridge's link or phone list is reported for each of its phones
 * (`onPresence(id, { online, reason })`), which ends a running call and the owner's
 * hold on a phone that went (device-registry.js). Calls run over BridgeAdb; when
 * the link ends under them they fail with DEVICE_UNAVAILABLE and the link's
 * reason. `create`, `reset` and `remove` refuse with DEVICE_NOT_SUPPORTED: a phone
 * is added and forgotten by the owner (DeviceService#addPhone, #remove).
 *
 * The hub and the bridge store exist after the device service (device-bridge-wiring.js
 * calls `attach`); before that every phone is offline.
 */
const unsupported = (action) =>
  Promise.reject(deviceError("DEVICE_NOT_SUPPORTED", { action }));

export class BridgeSource {
  /** `kit()` is the phone kit (device-bridges/phone-kit.js) or null. */
  constructor({ kit = () => null } = {}) {
    this.kit = kit;
    this.counted = false;
    this.managed = false;
    this.hub = null;
    this.bridges = null;
    this.phones = () => [];
    this.adbs = new Map();
    this.detach = [];
    this.onExit = null;
    this.onPresence = null;
  }

  /**
   * Connects the source to `hub` (BridgeHub) and `bridges` (BridgeStore);
   * `phones(bridgeId?)` lists the phone records of a bridge, or of every bridge.
   * Every phone's presence is reported now and at each change.
   */
  attach({ hub, bridges, phones }) {
    Object.assign(this, { hub, bridges, phones });
    const tell = (bridgeId) => this.#announce(this.phones(bridgeId));
    this.detach.push(hub.onConnection(tell), hub.onPhones(tell));
    this.#announce(this.phones());
  }

  /** Reports the presence of the phone of `record` (a record the owner just added). */
  announce(record) {
    this.#announce([record]);
  }

  #announce(records) {
    for (const record of records) {
      const reason = this.availability(record);
      try {
        this.onPresence?.(record.id, { online: !reason, reason });
      } catch {
        // A listener's failure is not the source's.
      }
    }
  }

  /** The name of the computer the phone of `record` belongs to, or null. */
  placeName(record) {
    try {
      return this.bridges?.get(record.bridge?.id)?.name ?? null;
    } catch {
      return null;
    }
  }

  /** The phone `identity` the bridge `bridgeId` found now, or null. */
  found(bridgeId, identity) {
    return this.hub?.found(bridgeId).find((phone) => phone.identity === identity) ?? null;
  }

  availability(record) {
    if (!record) return null;
    if (!this.hub) return "DEVICE_BRIDGE_OFFLINE";
    const bridgeId = record.bridge?.id;
    try {
      this.bridges.get(bridgeId);
    } catch {
      return "DEVICE_BRIDGE_UNPAIRED";
    }
    const link = this.hub.connection(bridgeId);
    if (!link) return "DEVICE_BRIDGE_OFFLINE";
    if (!link.supported) return "DEVICE_BRIDGE_OUTDATED";
    const android = link.hello?.capabilities?.android;
    if (!android || android.problem) return "DEVICE_BRIDGE_ADB_UNAVAILABLE";
    const phone = this.found(bridgeId, record.bridge.identity);
    if (phone?.state === "unauthorized") return "DEVICE_PHONE_UNAUTHORIZED";
    if (phone?.state === "ambiguous") return "DEVICE_PHONE_AMBIGUOUS";
    if (!this.hub.route(bridgeId, record.bridge.identity))
      return "DEVICE_PHONE_DISCONNECTED";
    return null;
  }

  #unavailable(record) {
    return deviceError("DEVICE_UNAVAILABLE", {
      reason: this.availability(record) ?? "DEVICE_BRIDGE_OFFLINE",
    });
  }

  // The adb serial of the phone of `record` and the adb of its bridge.
  #reach(record) {
    const reason = this.availability(record);
    if (reason) throw deviceError("DEVICE_UNAVAILABLE", { reason });
    const bridgeId = record.bridge.id;
    let adb = this.adbs.get(bridgeId);
    if (!adb) {
      adb = new BridgeAdb({
        link: () => this.hub?.connection(bridgeId) ?? null,
        offline: () => this.#unavailable(record),
      });
      this.adbs.set(bridgeId, adb);
    }
    return { serial: this.hub.route(bridgeId, record.bridge.identity), adb };
  }

  create() {
    return unsupported("create");
  }

  async start(record) {
    return { serial: this.#reach(record).serial };
  }

  async stop() {}

  reset() {
    return unsupported("reset");
  }

  remove() {
    return unsupported("delete");
  }

  state(record) {
    if (this.availability(record)) return { state: "stopped", serial: null };
    return {
      state: "running",
      serial: this.hub.route(record.bridge.id, record.bridge.identity),
    };
  }

  async exec(record, args, options) {
    const { serial, adb } = this.#reach(record);
    return adb.exec(serial, args, options);
  }

  async spawnOn(record, args) {
    const { serial, adb } = this.#reach(record);
    return adb.spawnClient(serial, args);
  }

  async connect(record, service, options) {
    const { serial, adb } = this.#reach(record);
    return adb.connect(serial, service, options);
  }

  ports() {
    return [];
  }

  async diskBytes() {
    return 0;
  }

  async reclaim() {
    return [];
  }

  /** Nothing of a phone runs here; the links close with the bridges (shutdown). */
  async close() {
    for (const off of this.detach.splice(0)) off();
  }

  /** The scrcpy server for phones: the phone kit's, which needs no emulator SDK. */
  scrcpyServer() {
    return this.kit()?.scrcpyServer() ?? null;
  }
}
