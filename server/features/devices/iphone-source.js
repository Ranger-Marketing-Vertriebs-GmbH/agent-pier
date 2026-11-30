import {
  IOS_ANSWER_MARGIN_MS,
  IPHONE_REQUEST_BUDGET_MS,
} from "../device-bridges/protocol/ios-budgets.js";
import { deviceError } from "./device-source.js";
import { iosBridgeCalls, iosFailure } from "./ios/ios-bridge-calls.js";

/*
 * The device source `iphone` (the contract is in device-source.js): the iPhones
 * plugged into a paired Mac that the owner added (device-bridges/, AGENTPIER-515
 * stage 3). A record names the bridge and the phone's hardware UDID there. An
 * iPhone is the owner's own phone, like an Android phone of a bridge: neither
 * managed nor counted, never created, booted, erased or deleted. It runs while it
 * is there, and is added and forgotten by the owner only (DeviceService#addFound
 * "iphone", #remove). The Mac does the work (client/ios/: devicectl, and
 * WebDriverAgent on the phone); this source only asks it, by the typed requests
 * and channels the simulators use (ios/ios-bridge-calls.js) with the iPhone's
 * udid, never a free command line.
 *
 * Why an iPhone is not there (`availability`, and the `reason` of
 * DEVICE_UNAVAILABLE):
 *   DEVICE_BRIDGE_UNPAIRED             its bridge was unpaired
 *   DEVICE_BRIDGE_OFFLINE              its bridge has no link, or has not listed its
 *                                      iPhones yet on this one
 *   DEVICE_BRIDGE_OUTDATED             the bridge speaks a protocol AgentPier no
 *                                      longer does
 *   DEVICE_BRIDGE_IPHONE_UNAVAILABLE   the Mac cannot serve iPhones (its hello's
 *                                      `ios-device` is missing, or Xcode or
 *                                      devicectl has a problem)
 *   DEVICE_IPHONE_NEEDS_SIGNING        the Mac has no paid Apple team to sign with
 *                                      (no Xcode account, none chosen, a free one,
 *                                      or one Xcode no longer lists)
 *   DEVICE_IPHONE_DISCONNECTED         the Mac does not see the phone (unplugged,
 *                                      or off its network)
 *   DEVICE_IPHONE_UNPAIRED             the phone no longer trusts the Mac
 *   DEVICE_IPHONE_DEVELOPER_MODE_OFF   Developer Mode is off on the phone
 *   DEVICE_IPHONE_PREPARING            the Mac is preparing it for development
 *                                      (mounting its developer disk image)
 *   DEVICE_IPHONE_OS_TOO_OLD           it runs an iOS older than 17
 *
 * The phone's own reasons come before DEVICE_IPHONE_NEEDS_SIGNING (the owner plugs
 * it in or trusts the Mac first), the Mac's other reasons before both. While only
 * devicectl fails on the Mac (DEVICECTL_FAILED), an iPhone it listed on this link
 * is judged by that list alone.
 *
 * Every change of a bridge's link, capability or iPhone list is reported for each
 * of its iPhones (`onPresence(id, { online, reason })`), which ends a running call
 * and the owner's hold on a phone that went (device-registry.js).
 *
 * Calls: `ios` and `iosStream` (device-source.js), with the iPhones' budgets
 * (IPHONE_REQUEST_MS, IPHONE_CHANNEL_MS). A refusal of the bridge keeps its code
 * when it is a device code; a phone gone between the list and the call is
 * DEVICE_UNAVAILABLE with its reason, a link that ends DEVICE_UNAVAILABLE
 * (DEVICE_BRIDGE_OFFLINE), a bridge that does not answer in time
 * DEVICE_BRIDGE_TIMEOUT, anything else DEVICE_IPHONE_FAILED. `create`, `reset` and
 * `remove` refuse DEVICE_NOT_SUPPORTED, and so does `exec` (action "exec-ios").
 *
 * `forgotten(record)`: the owner forgot the iPhone; its Mac is asked to end and
 * remove AgentPier's own UI driver app on it (`ios.forget`), nothing else. Best
 * effort: a Mac that is away or refuses is logged, the record is gone all the
 * same. An unpaired bridge removes it by itself.
 *
 * The hub and the bridge store exist after the device service (device-bridge-
 * wiring.js calls `attach`); before that every iPhone is offline.
 */
// How long AgentPier waits for each request: the bridge's budget
// (protocol/ios-budgets.js) and a margin for the link.
export const IPHONE_REQUEST_MS = Object.freeze(
  Object.fromEntries(
    Object.entries(IPHONE_REQUEST_BUDGET_MS).map(([op, ms]) => [
      op,
      ms + IOS_ANSWER_MARGIN_MS,
    ]),
  ),
);
// How long the bridge may take to accept an `ios` channel. A screenshot needs the
// phone's UI driver (devicectl has none), as `source` and `video` do, which may be
// built and started first. `source` is accepted once WDA sent the tree, which takes
// 5 to 15 s on a real iPhone (WDA's own limit is 60 s), after a start of up to 45 s.
const RUNNER_MS = 90_000;
export const IPHONE_CHANNEL_MS = Object.freeze({
  screenshot: RUNNER_MS,
  pull: 45_000,
  logs: 45_000,
  crashes: 45_000,
  source: 120_000,
  video: RUNNER_MS,
});
// The found state of a phone that is not ready, as the reason it is not there.
const STATE_REASONS = Object.freeze({
  disconnected: "DEVICE_IPHONE_DISCONNECTED",
  unpaired: "DEVICE_IPHONE_UNPAIRED",
  "developer-mode-off": "DEVICE_IPHONE_DEVELOPER_MODE_OFF",
  preparing: "DEVICE_IPHONE_PREPARING",
  "os-too-old": "DEVICE_IPHONE_OS_TOO_OLD",
});
// The Mac's problems that are about signing (bridge-hello.js IOS_DEVICE_PROBLEMS).
const SIGNING = new Set([
  "XCODE_NO_ACCOUNT",
  "TEAM_NOT_SET",
  "TEAM_FREE",
  "TEAM_UNKNOWN",
]);
// How long the owner's removal or unpairing waits for the Mac to remove
// AgentPier's UI driver from an iPhone (its own work is bounded at 60 s).
export const FORGET_WAIT_MS = 10_000;
// What the bridge says when the phone left between its list and the call.
const GONE = [
  "DEVICE_IPHONE_DISCONNECTED",
  "DEVICE_IPHONE_UNPAIRED",
  "DEVICE_IPHONE_DEVELOPER_MODE_OFF",
];
const unsupported = (action) =>
  Promise.reject(deviceError("DEVICE_NOT_SUPPORTED", { action }));

/** The refusal a failed request or channel of an iPhone's bridge stands for. */
export const iphoneFailure = (error) =>
  iosFailure(error, { gone: GONE, fallback: "DEVICE_IPHONE_FAILED" });

export class IphoneSource {
  /**
   * `log(line)` hears what failed in the background; `note(line)` hears what is
   * expected and needs no one's attention.
   */
  constructor({
    log = (line) => console.warn(line),
    note = (line) => console.info(line),
    forgetWaitMs = FORGET_WAIT_MS,
  } = {}) {
    this.forgetWaitMs = forgetWaitMs;
    this.counted = false;
    this.managed = false;
    this.log = log;
    this.note = note;
    this.hub = null;
    this.bridges = null;
    this.iphones = () => [];
    this.detach = [];
    this.calls = iosBridgeCalls({
      reach: (record) => this.#reach(record),
      link: (bridgeId) => this.hub?.connection(bridgeId) ?? null,
      offline: (bridgeId) =>
        deviceError("DEVICE_UNAVAILABLE", {
          reason: this.ready(bridgeId) ?? "DEVICE_BRIDGE_OFFLINE",
        }),
      budgets: IPHONE_REQUEST_MS,
      channelMs: IPHONE_CHANNEL_MS,
      failure: iphoneFailure,
    });
    this.onExit = null;
    this.onPresence = null;
  }

  /**
   * Connects the source to `hub` (BridgeHub) and `bridges` (BridgeStore);
   * `iphones(bridgeId?)` lists the iPhone records of a bridge, or of every bridge.
   * Every iPhone's presence is reported now and at each change.
   */
  attach({ hub, bridges, iphones }) {
    Object.assign(this, { hub, bridges, iphones });
    const tell = (bridgeId) => this.#announce(this.iphones(bridgeId));
    this.detach.push(hub.onConnection(tell), hub.onIphones(tell));
    this.#announce(this.iphones());
  }

  /** Reports the presence of the iPhone of `record` (one the owner just added). */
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

  /** Bridge `bridgeId` was unpaired: what this source kept for it goes. */
  forget(bridgeId) {
    this.calls.forget(bridgeId);
  }

  /** The name of the computer the iPhone of `record` is plugged into, or null. */
  placeName(record) {
    try {
      return this.bridges?.get(record.bridge?.id)?.name ?? null;
    } catch {
      return null;
    }
  }

  /**
   * The iPhone `udid` bridge `bridgeId` lists now, as the owner adds it
   * (device-create.js addFound): `{ udid, name, model, os, transport, state }`
   * (bridge-iphones.js), or null.
   */
  found(bridgeId, udid) {
    if (typeof udid !== "string") return null;
    return this.hub?.iphones(bridgeId).find((entry) => entry.udid === udid) ?? null;
  }

  // Why the Mac of bridge `bridgeId` cannot serve iPhones now: `away`, a reason
  // that keeps every one of them from working, and `signing`
  // (DEVICE_IPHONE_NEEDS_SIGNING) while it has no paid team to sign with. With
  // `listed`, a Mac whose devicectl fails is not away for an iPhone it listed on
  // this link: the list it sent is the last word.
  #macReason(bridgeId, { listed = false } = {}) {
    const away = (reason) => ({ away: reason, signing: null });
    if (!this.hub) return away("DEVICE_BRIDGE_OFFLINE");
    try {
      this.bridges.get(bridgeId);
    } catch {
      return away("DEVICE_BRIDGE_UNPAIRED");
    }
    const connection = this.hub.connection(bridgeId);
    if (!connection) return away("DEVICE_BRIDGE_OFFLINE");
    if (!connection.supported) return away("DEVICE_BRIDGE_OUTDATED");
    const device = connection.hello?.capabilities?.["ios-device"];
    if (!device) return away("DEVICE_BRIDGE_IPHONE_UNAVAILABLE");
    const { problem } = device;
    const signing =
      SIGNING.has(problem) || !device.team ? "DEVICE_IPHONE_NEEDS_SIGNING" : null;
    const judged =
      listed && problem === "DEVICECTL_FAILED" && this.hub.listed(bridgeId, "iphones");
    if (problem && !SIGNING.has(problem) && !judged)
      return away("DEVICE_BRIDGE_IPHONE_UNAVAILABLE");
    return { away: null, signing };
  }

  /**
   * Null when the Mac of bridge `bridgeId` can serve an iPhone the owner adds now,
   * else why not: a reason of `availability` of the Mac itself
   * (DEVICE_IPHONE_NEEDS_SIGNING, DEVICE_BRIDGE_IPHONE_UNAVAILABLE, ...).
   */
  ready(bridgeId) {
    const { away, signing } = this.#macReason(bridgeId);
    return away ?? signing;
  }

  // The phone's own step (plug it in, trust the Mac) comes before the Mac's team;
  // a Mac that cannot serve iPhones at all comes first.
  availability(record) {
    if (!record) return null;
    const bridgeId = record.bridge?.id;
    const { away, signing } = this.#macReason(bridgeId, { listed: true });
    if (away) return away;
    // Until the link's first list, the Mac has not said which iPhones it sees.
    if (!this.hub.listed(bridgeId, "iphones")) return "DEVICE_BRIDGE_OFFLINE";
    const entry = this.found(bridgeId, record.bridge.identity);
    if (!entry) return "DEVICE_IPHONE_DISCONNECTED";
    return STATE_REASONS[entry.state] ?? signing;
  }

  state(record) {
    return { state: this.availability(record) ? "stopped" : "running", serial: null };
  }

  // The link of the bridge of `record`, refused while the iPhone is not there.
  #reach(record) {
    const reason = this.availability(record);
    if (reason) throw deviceError("DEVICE_UNAVAILABLE", { reason });
    return this.hub.connection(record.bridge.id).mux;
  }

  ios(record, op, args, options) {
    return this.calls.ios(record, op, args, options);
  }

  iosStream(record, op, args, options) {
    return this.calls.iosStream(record, op, args, options);
  }

  /**
   * The owner forgot the iPhone of `record` (or unpairs its Mac): its Mac ends and
   * removes AgentPier's UI driver app on it (`ios.forget`). Never throws; resolves
   * when that is over or failed, or after `forgetWaitMs` at the latest (the Mac
   * goes on with it then, and its answer is logged as before). A Mac that is away
   * is not asked: nothing is removed then.
   */
  forgotten(record) {
    let timer;
    const bound = new Promise((resolve) => {
      timer = setTimeout(resolve, this.forgetWaitMs);
      timer.unref?.();
    });
    return Promise.race([this.#forget(record), bound]).finally(() => clearTimeout(timer));
  }

  async #forget(record) {
    const connection = this.hub?.connection(record?.bridge?.id);
    if (!connection?.supported || !connection.hello?.capabilities?.["ios-device"]) return;
    try {
      await connection.mux.request(
        { t: "ios.forget", udid: record.bridge.identity },
        { timeoutMs: IPHONE_REQUEST_MS.forget },
      );
    } catch (error) {
      // A bridge that has no remover yet does not know the request: expected, so
      // only noted, never warned about.
      if (error?.code === "DEVICE_BRIDGE_UNHANDLED")
        this.note(`iPhone ${record.id}: its bridge does not remove the UI driver yet.`);
      else
        this.log(
          `iPhone ${record.id}: the UI driver was not removed (${iphoneFailure(error).code}).`,
        );
    }
  }

  create() {
    return unsupported("create");
  }

  /** Resolves while the iPhone is there; it is never booted. */
  async start(record) {
    const reason = this.availability(record);
    if (reason) throw deviceError("DEVICE_UNAVAILABLE", { reason });
    return { serial: null };
  }

  async stop() {}

  reset() {
    return unsupported("reset");
  }

  remove() {
    return unsupported("delete");
  }

  exec() {
    return unsupported("exec-ios");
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

  /** The iPhones stay as they are; this source's channels end. */
  async close() {
    for (const off of this.detach.splice(0)) off();
    this.calls.close();
  }
}
