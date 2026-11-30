import { PassThrough } from "node:stream";
import {
  IOS_ANSWER_MARGIN_MS,
  IOS_REQUEST_BUDGET_MS,
} from "../device-bridges/protocol/ios-budgets.js";
import { BridgeAdb } from "./bridge-adb.js";
import { deviceError } from "./device-source.js";
import { SimulatorDrafts, macName } from "./simulator-drafts.js";

export { macName };

/*
 * The device source `simulator` (the contract is in device-source.js): the iOS
 * Simulators of paired Macs (device-bridges/, AGENTPIER-512). A record names the
 * bridge and the simulator's udid there. Its simulators are managed (AgentPier
 * creates, boots and shuts them down through the bridge) but not counted: they run
 * on the owner's Mac, so they take no host slot and the limits are the Mac's own
 * (`admit`). The bridge does the work (client/ios/: simctl and WebDriverAgent);
 * this source only asks it, by typed requests and the `ios` channel, never a free
 * command line.
 *
 * Why a simulator is not there (`availability`, and the `reason` of
 * DEVICE_UNAVAILABLE):
 *   DEVICE_BRIDGE_UNPAIRED            its bridge was unpaired
 *   DEVICE_BRIDGE_OFFLINE             its bridge has no link, or has not listed its
 *                                     simulators yet on this one
 *   DEVICE_BRIDGE_OUTDATED            the bridge speaks a protocol AgentPier no
 *                                     longer does
 *   DEVICE_BRIDGE_IOS_UNAVAILABLE     the Mac cannot serve simulators (its hello's
 *                                     `ios-simulator` is missing or has a problem)
 *   DEVICE_SIMULATOR_MISSING          the Mac does not list it (deleted in Xcode);
 *                                     the record stays, and a simulator with that
 *                                     udid that shows again is the same device
 *   DEVICE_SIMULATOR_RUNTIME_MISSING  it is listed, but its iOS runtime is gone
 *
 * Whether it runs is the Mac's word: every list the bridge sends is reported for
 * each of its simulators (`onPresence(id, { online, reason, state })`, state
 * "running" while it is booted, whoever booted it, else "stopped"), and so are its
 * link and capability changes. A simulator shut down in Simulator.app ends the call
 * on it with DEVICE_NOT_RUNNING (device-registry.js).
 *
 * Lifecycle: `create` asks `ios.create` and resolves the udid as the record's
 * patch (a simulator just created counts as there until the Mac's first list
 * names it). A create that got no answer may have happened on the Mac: its record
 * stays as a draft (`keepsDraft`) until a list settles it (simulator-drafts.js).
 * `start` is `ios.boot`, `stop` `ios.shutdown` (which ends its WebDriverAgent
 * runner there), `reset` `ios.erase`, `remove` `ios.delete`. A
 * simulator AgentPier did not create (`owned: false`) is never erased or deleted:
 * refused here with DEVICE_SIMULATOR_NOT_OWNED before anything is sent, and the
 * bridge refuses it again by its own list. A simulator already deleted on the Mac
 * is removed without a word to it. Shutting AgentPier down leaves the simulators
 * running: they are the Mac's, as phones are (`close` ends this source's channels
 * only, `reclaim` does nothing).
 *
 * WebDriverAgent (the UI driver) is fetched on the Mac on demand: this source asks
 * `ios.prepare` when a simulator is added or created there (`announce`), and at a
 * link's welcome when that bridge has simulator records.
 *
 * Calls: `ios(record, op, args, options)` sends request `ios.<op>` with the udid
 * and resolves its answer; `iosStream(record, op, args, options)` opens an `ios`
 * channel with `op` and resolves its stream 0 as a Readable (ended when the bridge
 * is done, errored with the refusal otherwise; destroying it closes the channel).
 * `args.file`, a host file, is uploaded once as a blob and sent as `blob` (install,
 * push). `options`: `signal` (DEVICE_ADB_CANCELLED once it aborts) and `timeoutMs`
 * (the operation's default otherwise). A refusal of the bridge keeps its code when
 * it is a device code; a link that ends is DEVICE_UNAVAILABLE with its reason, a
 * bridge that does not answer in time DEVICE_BRIDGE_TIMEOUT, anything else
 * DEVICE_SIMULATOR_FAILED. `exec` refuses DEVICE_NOT_SUPPORTED (action
 * "exec-ios"): a simulator has no adb.
 *
 * The hub and the bridge store exist after the device service (device-bridge-
 * wiring.js calls `attach`); before that every simulator is offline.
 */

// Per bridge: simulators AgentPier created there, and simulators it knows that run
// at once (constants in stage 2; the bridge keeps the same limits itself).
export const SIMULATOR_LIMITS = Object.freeze({ created: 5, running: 3 });

// How long AgentPier waits for each request: the bridge answers within its budget
// (protocol/ios-budgets.js, which covers the simctl calls a request is made of),
// and a margin for the link.
const RUNNER_MS = 90_000;
export const IOS_REQUEST_MS = Object.freeze(
  Object.fromEntries(
    Object.entries(IOS_REQUEST_BUDGET_MS).map(([op, ms]) => [
      op,
      ms + IOS_ANSWER_MARGIN_MS,
    ]),
  ),
);
// How long the bridge may take to accept an `ios` channel (`source` and `video`
// may start the runner first).
export const IOS_CHANNEL_MS = Object.freeze({
  screenshot: 45_000,
  pull: 45_000,
  logs: 45_000,
  crashes: 45_000,
  source: RUNNER_MS,
  video: RUNNER_MS,
});
const SLOTS = new Set(["starting", "running", "stopping"]);
const stable = (code) => typeof code === "string" && /^DEVICES?_[A-Z0-9_]+$/.test(code);
// The mux's own words for a link or channel that closed under a call; never shown.
const link = (code) => /^DEVICE_BRIDGE_(?:CHANNEL_)?CLOSED$/.test(code ?? "");

/** The refusal a failed request or channel of the bridge stands for. */
export function iosFailure(error) {
  if (error?.code === "DEVICE_UNAVAILABLE") return error;
  const code = error?.code;
  const detail = typeof error?.detail === "string" ? error.detail : undefined;
  // A simulator gone from the Mac between the list and the call.
  if (code === "DEVICE_SIMULATOR_MISSING")
    return deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_SIMULATOR_MISSING" });
  if (link(code))
    return deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_BRIDGE_OFFLINE" });
  if (typeof code === "string" && code.endsWith("_TIMEOUT"))
    return deviceError("DEVICE_BRIDGE_TIMEOUT");
  if (stable(code)) return deviceError(code, detail ? { detail } : {});
  const named = typeof code === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(code);
  return deviceError(
    "DEVICE_SIMULATOR_FAILED",
    named ? { detail: [code, detail].filter(Boolean).join(": ") } : {},
  );
}

// `promise`, or DEVICE_ADB_CANCELLED once `signal` aborts (what was asked goes on
// at the bridge; its late answer is dropped).
function cancellable(promise, signal, code = "DEVICE_ADB_CANCELLED") {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(deviceError(code));
  let stop;
  const aborted = new Promise((_, reject) => {
    stop = () => reject(deviceError(code));
    signal.addEventListener("abort", stop, { once: true });
  });
  return Promise.race([promise, aborted]).finally(() =>
    signal.removeEventListener("abort", stop),
  );
}

export class SimulatorSource {
  constructor() {
    this.counted = false;
    this.managed = true;
    this.hub = null;
    this.bridges = null;
    this.simulators = () => [];
    this.uploads = new Map();
    this.channels = new Set();
    this.detach = [];
    // The links that were asked to prepare WebDriverAgent at their welcome.
    this.prepared = new WeakSet();
    this.drafts = new SimulatorDrafts({
      createMs: IOS_REQUEST_MS.create,
      records: (bridgeId) => this.simulators(bridgeId),
      list: (bridgeId) =>
        this.hub?.listed(bridgeId) ? this.hub.simulators(bridgeId) : null,
    });
    this.onExit = null;
    this.onPresence = null;
  }

  /**
   * Connects the source to `hub` (BridgeHub) and `bridges` (BridgeStore);
   * `simulators(bridgeId?)` lists the simulator records of a bridge, or of every
   * bridge; `changed()` signals the bridges' topic (a found simulator names its
   * device there). Every simulator's presence is reported now and at each change.
   * `drafts` settles the records whose create left no udid (simulator-drafts.js):
   * `creating(id)` says one is being created now, `settle(id, udid | null)`
   * (DeviceService#settleDraft) adopts the udid or drops the record.
   */
  attach({ hub, bridges, simulators, changed = () => {}, drafts }) {
    Object.assign(this, { hub, bridges, simulators, changed });
    if (drafts) this.drafts.hooks = drafts;
    const tell = (bridgeId) => {
      this.drafts.listed(bridgeId);
      this.#announce(this.simulators(bridgeId));
    };
    this.detach.push(
      hub.onConnection((bridgeId, connection) => {
        tell(bridgeId);
        if (connection) this.#welcome(bridgeId, connection);
      }),
      hub.onSimulators(tell),
    );
    this.#announce(this.simulators());
  }

  /**
   * Reports the presence of the simulator of `record` (one the owner just added or
   * AgentPier just created) and asks its Mac to fetch WebDriverAgent.
   */
  announce(record) {
    this.#announce([record]);
    try {
      this.changed?.();
    } catch {
      // The topic's failure is not the source's.
    }
    this.prepare(record.bridge.id).catch(() => {});
  }

  /**
   * Whether the record of a create that failed with `error` stays as a draft:
   * the request reached the Mac and no answer came (a timeout, a link that ended),
   * so the simulator may exist there. The Mac's list settles it
   * (simulator-drafts.js).
   */
  keepsDraft(_record, error) {
    return error?.uncertain === true;
  }

  /** Bridge `bridgeId` was unpaired: what this source kept for it goes. */
  forget(bridgeId) {
    this.uploads.delete(bridgeId);
  }

  #announce(records) {
    for (const record of records) {
      if (record.bridge?.identity === null) continue;
      const reason = this.availability(record);
      try {
        this.onPresence?.(record.id, {
          online: !reason,
          reason,
          state: reason ? "stopped" : this.state(record).state,
        });
      } catch {
        // A listener's failure is not the source's.
      }
    }
  }

  // A link that said hello, of a bridge with simulator records: its Mac fetches
  // WebDriverAgent now rather than at the first look at a screen.
  #welcome(bridgeId, connection) {
    if (this.prepared.has(connection.mux) || !this.simulators(bridgeId).length) return;
    if (this.#iosProblem(connection) !== null) return;
    this.prepared.add(connection.mux);
    this.prepare(bridgeId).catch(() => {});
  }

  /**
   * Asks bridge `bridgeId` to fetch WebDriverAgent (`retry`: again after a failed
   * download) and resolves `{ wda: { version, state, problem } }`. Throws
   * DEVICE_BRIDGE_NOT_FOUND (404), DEVICE_BRIDGE_OFFLINE or
   * DEVICE_BRIDGE_IOS_UNAVAILABLE.
   */
  async prepare(bridgeId, { retry = false } = {}) {
    this.bridges?.get(bridgeId);
    const connection = this.hub?.connection(bridgeId);
    if (!connection) throw deviceError("DEVICE_BRIDGE_OFFLINE");
    if (!connection.supported) throw deviceError("DEVICE_BRIDGE_OUTDATED");
    if (this.#iosProblem(connection) !== null)
      throw deviceError("DEVICE_BRIDGE_IOS_UNAVAILABLE");
    try {
      return await connection.mux.request(
        { t: "ios.prepare", ...(retry && { retry: true }) },
        { timeoutMs: IOS_REQUEST_MS.prepare },
      );
    } catch (error) {
      throw iosFailure(error);
    }
  }

  /**
   * Whether the owner allowed on the Mac of `record` that apps and files are put
   * onto its simulators (its `ios-simulator` capability's `apps`, which the bridge
   * reports within a poll of a change): false when it says not, null when it is not
   * known. The bridge refuses again by its own config whatever this says.
   */
  appsAllowed(record) {
    const ios = this.hub?.connection(record?.bridge?.id)?.hello?.capabilities?.[
      "ios-simulator"
    ];
    return typeof ios?.apps === "boolean" ? ios.apps : null;
  }

  /** The name of the computer the simulator of `record` belongs to, or null. */
  placeName(record) {
    try {
      return this.bridges?.get(record.bridge?.id)?.name ?? null;
    } catch {
      return null;
    }
  }

  // The simulator `udid` as bridge `bridgeId` lists it now, or null.
  #entry(bridgeId, udid) {
    if (typeof udid !== "string") return null;
    return this.hub?.simulators(bridgeId).find((entry) => entry.udid === udid) ?? null;
  }

  /**
   * The simulator `udid` bridge `bridgeId` lists now, as the owner adds it
   * (device-create.js addSimulator): `{ name, model, runtime }` (the ids of its
   * device type and runtime), or null.
   */
  found(bridgeId, udid) {
    const entry = this.#entry(bridgeId, udid);
    return entry
      ? {
          name: entry.name,
          model: entry.deviceType.id,
          runtime: entry.runtime.id,
          created: entry.created,
        }
      : null;
  }

  // Null when the link's Mac serves simulators, else its problem or "none".
  #iosProblem(connection) {
    const ios = connection?.hello?.capabilities?.["ios-simulator"];
    if (!ios) return "none";
    return ios.problem ?? null;
  }

  /**
   * Where a simulator AgentPier creates on bridge `bridgeId` goes: the device
   * type and runtime asked for (ids the Mac reports), or its newest runtime and
   * the first iPhone type it lists (simctl lists the newest first). Resolves the
   * create's `options` (`{ bridgeId, deviceType, runtime }`). Throws
   * DEVICE_BRIDGE_NOT_FOUND (404), DEVICE_UNAVAILABLE (DEVICE_BRIDGE_OFFLINE,
   * DEVICE_BRIDGE_OUTDATED), DEVICE_BRIDGE_IOS_UNAVAILABLE when the Mac cannot
   * serve simulators or lists no iPhone or runtime, and DEVICE_INPUT_INVALID (400)
   * for a device type or runtime it does not report.
   */
  placement(bridgeId, { deviceType, runtime } = {}) {
    this.bridges?.get(bridgeId);
    const connection = this.hub?.connection(bridgeId);
    if (!connection)
      throw deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_BRIDGE_OFFLINE" });
    if (!connection.supported)
      throw deviceError("DEVICE_UNAVAILABLE", { reason: "DEVICE_BRIDGE_OUTDATED" });
    if (this.#iosProblem(connection) !== null)
      throw deviceError("DEVICE_BRIDGE_IOS_UNAVAILABLE");
    const ios = connection.hello.capabilities["ios-simulator"];
    const invalid = () => deviceError("DEVICE_INPUT_INVALID", { status: 400 });
    const pick = (list, wanted, fallback) => {
      if (wanted === undefined || wanted === null) return fallback?.id;
      if (typeof wanted !== "string" || !list.some((entry) => entry.id === wanted))
        throw invalid();
      return wanted;
    };
    const type = pick(
      ios.deviceTypes,
      deviceType,
      ios.deviceTypes.find((entry) => entry.family === "iPhone"),
    );
    const version = pick(ios.runtimes, runtime, ios.runtimes[0]);
    if (!type || !version) throw deviceError("DEVICE_BRIDGE_IOS_UNAVAILABLE");
    return { bridgeId, deviceType: type, runtime: version };
  }

  // Null, or why no simulator of bridge `bridgeId` can be reached now.
  #bridgeReason(bridgeId) {
    if (!this.hub) return "DEVICE_BRIDGE_OFFLINE";
    try {
      this.bridges.get(bridgeId);
    } catch {
      return "DEVICE_BRIDGE_UNPAIRED";
    }
    const connection = this.hub.connection(bridgeId);
    if (!connection) return "DEVICE_BRIDGE_OFFLINE";
    if (!connection.supported) return "DEVICE_BRIDGE_OUTDATED";
    if (this.#iosProblem(connection) !== null) return "DEVICE_BRIDGE_IOS_UNAVAILABLE";
    return null;
  }

  availability(record) {
    if (!record) return null;
    const bridgeId = record.bridge?.id;
    const away = this.#bridgeReason(bridgeId);
    if (away) return away;
    // A simulator being created has no udid yet: its Mac is what counts. A draft
    // no create works on waits for the Mac's list (`#settle`).
    if (record.bridge.identity === null)
      return record.id && !this.drafts.hooks.creating(record.id)
        ? "DEVICE_SIMULATOR_MISSING"
        : null;
    // Until the link's first list, the Mac has not said which simulators it has.
    if (!this.hub.listed(bridgeId)) return "DEVICE_BRIDGE_OFFLINE";
    const entry = this.#entry(bridgeId, record.bridge.identity);
    if (!entry && this.drafts.fresh(record.bridge.identity)) return null;
    if (!entry) return "DEVICE_SIMULATOR_MISSING";
    if (!entry.available) return "DEVICE_SIMULATOR_RUNTIME_MISSING";
    return null;
  }

  state(record) {
    const entry =
      !this.availability(record) && this.#entry(record.bridge.id, record.bridge.identity);
    const state = {
      booted: "running",
      booting: "starting",
      "shutting-down": "stopping",
    }[entry?.state];
    return { state: state ?? "stopped", serial: null };
  }

  /**
   * The Mac's own limits (SIMULATOR_LIMITS): at most `created` simulators
   * AgentPier created on one bridge, and `running` of those it knows running at
   * once there. `devices` are every simulator record with its state
   * (device-create.js sourceDevices). Throws DEVICE_LIMIT_TOTAL or
   * DEVICE_LIMIT_RUNNING with `place`, the bridge's id.
   */
  admit(record, intent, { devices = [] } = {}) {
    const place = record.bridge.id;
    const here = devices.filter(
      (device) => device.record.bridge?.id === place && device.record.id !== record.id,
    );
    if (intent === "create") {
      if (here.filter((device) => device.record.owned).length >= SIMULATOR_LIMITS.created)
        throw deviceError("DEVICE_LIMIT_TOTAL", { place });
      return;
    }
    if (
      here.filter((device) => SLOTS.has(device.state)).length >= SIMULATOR_LIMITS.running
    )
      throw deviceError("DEVICE_LIMIT_RUNNING", { place });
  }

  // The link of the bridge of `record`, refused while the simulator is not there.
  #reach(record) {
    const reason = this.availability(record);
    if (reason) throw deviceError("DEVICE_UNAVAILABLE", { reason });
    return this.hub.connection(record.bridge.id).mux;
  }

  // The uploads of the bridge of `record` (BridgeAdb's blobs).
  #uploads(record) {
    const bridgeId = record.bridge.id;
    let uploads = this.uploads.get(bridgeId);
    if (!uploads) {
      uploads = new BridgeAdb({
        link: () => this.hub?.connection(bridgeId) ?? null,
        offline: () =>
          deviceError("DEVICE_UNAVAILABLE", {
            reason: this.#bridgeReason(bridgeId) ?? "DEVICE_BRIDGE_OFFLINE",
          }),
      });
      this.uploads.set(bridgeId, uploads);
    }
    return uploads;
  }

  // Request `ios.<op>` on the bridge of `record`.
  async #request(record, op, fields, { signal, timeoutMs, cancelled } = {}) {
    if (!Object.hasOwn(IOS_REQUEST_MS, op)) throw TypeError(`No ios request ${op}.`);
    const mux = this.#reach(record);
    try {
      return await cancellable(
        // The type last: nothing a caller passes chooses another request.
        mux.request(
          { ...fields, t: `ios.${op}` },
          { timeoutMs: timeoutMs ?? IOS_REQUEST_MS[op] },
        ),
        signal,
        cancelled,
      );
    } catch (error) {
      const failure = iosFailure(error);
      // The Mac's own limit (client/ios/simulator-ops.js) is this bridge's.
      if (/^DEVICE_LIMIT_(?:TOTAL|RUNNING)$/.test(failure.code))
        failure.place = record.bridge.id;
      throw failure;
    }
  }

  async ios(record, op, args = {}, { signal, timeoutMs } = {}) {
    const { file, ...fields } = args;
    if (file !== undefined) {
      const mux = this.#reach(record);
      try {
        fields.blob = await cancellable(this.#uploads(record).upload(mux, file), signal);
      } catch (error) {
        throw iosFailure(error);
      }
    }
    return this.#request(
      record,
      op,
      { ...fields, udid: record.bridge.identity },
      { signal, timeoutMs },
    );
  }

  async iosStream(record, op, args = {}, { signal, timeoutMs } = {}) {
    if (!Object.hasOwn(IOS_CHANNEL_MS, op)) throw TypeError(`No ios channel ${op}.`);
    const mux = this.#reach(record);
    let channel;
    const opening = mux.open(
      "ios",
      { ...args, op, udid: record.bridge.identity },
      { timeoutMs: timeoutMs ?? IOS_CHANNEL_MS[op] },
    );
    try {
      channel = await cancellable(opening, signal);
    } catch (error) {
      // A channel that opens after the call ended is closed at once.
      opening.then(
        (late) => late.close(),
        () => {},
      );
      throw iosFailure(error);
    }
    this.channels.add(channel);
    channel.closed.then(() => this.channels.delete(channel));
    const out = channel.stream(0);
    const result = new PassThrough();
    out.on("error", (error) => result.destroy(iosFailure(error)));
    out.pipe(result);
    const abort = () => result.destroy(deviceError("DEVICE_ADB_CANCELLED"));
    signal?.addEventListener("abort", abort, { once: true });
    result.once("close", () => {
      signal?.removeEventListener("abort", abort);
      if (!channel.done) channel.close();
    });
    return result;
  }

  async create(record) {
    // Refused before it is sent: nothing reached the Mac.
    this.#reach(record);
    let answer;
    try {
      answer = await this.#request(record, "create", {
        name: macName(record.name),
        deviceType: record.model,
        runtime: record.runtime,
      });
    } catch (error) {
      // No answer: the Mac may have made it (keepsDraft).
      if (["DEVICE_BRIDGE_TIMEOUT", "DEVICE_UNAVAILABLE"].includes(error?.code))
        error.uncertain = true;
      throw error;
    }
    this.drafts.created(answer.udid);
    return { bridge: { id: record.bridge.id, identity: answer.udid } };
  }

  async start(record, { signal } = {}) {
    await this.#request(
      record,
      "boot",
      { udid: record.bridge.identity },
      { signal, cancelled: "DEVICE_START_CANCELLED" },
    );
    return { serial: null };
  }

  async stop(record) {
    await this.#request(record, "shutdown", { udid: record.bridge.identity });
  }

  async reset(record) {
    if (!record.owned) throw deviceError("DEVICE_SIMULATOR_NOT_OWNED");
    await this.#request(record, "erase", { udid: record.bridge.identity });
    return { image: null };
  }

  async remove(record) {
    if (!record.owned) throw deviceError("DEVICE_SIMULATOR_NOT_OWNED");
    // Nothing to delete: a create that never named its simulator, or one the
    // owner deleted on the Mac already.
    if (record.bridge.identity === null) return;
    if (this.availability(record) === "DEVICE_SIMULATOR_MISSING") return;
    try {
      await this.#request(record, "delete", { udid: record.bridge.identity });
    } catch (error) {
      if (error?.reason !== "DEVICE_SIMULATOR_MISSING") throw error;
    }
  }

  async exec() {
    throw deviceError("DEVICE_NOT_SUPPORTED", { action: "exec-ios" });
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

  /** The simulators stay as they are on their Macs; this source's channels end. */
  async close() {
    for (const off of this.detach.splice(0)) off();
    this.drafts.close();
    for (const channel of [...this.channels]) channel.close();
    this.channels.clear();
  }
}
