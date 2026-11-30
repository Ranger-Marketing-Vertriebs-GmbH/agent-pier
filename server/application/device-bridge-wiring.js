// Device bridges on `services`: the store of paired computers, the pairing codes,
// the hub that holds their links, the owner's routes, audit rows and the live topic
// `devices.bridges`. The machine paths are mounted by the app (http/bridge-endpoint.js,
// before the request check) and by attachDeviceView (http/bridge-websocket.js); both
// read `services.deviceBridges`.
import path from "node:path";
import { bridgeFiles } from "../features/device-bridges/bridge-files.js";
import { BridgeHub } from "../features/device-bridges/bridge-hub.js";
import { bridgeIdleAt } from "../features/device-bridges/bridge-idle.js";
import { BridgePairing } from "../features/device-bridges/bridge-pairing.js";
import { BridgeStore } from "../features/device-bridges/bridge-store.js";
import { PhoneKit } from "../features/device-bridges/phone-kit.js";
import { deviceBridgesChanged } from "../features/device-bridges/live-topics.js";
import { CLOSE } from "../features/device-bridges/protocol/constants.js";
import { deviceError } from "../features/devices/device-source.js";
import { IOS_REQUEST_MS, iosFailure } from "../features/devices/simulator-source.js";
import { IPHONE_REQUEST_MS, iphoneFailure } from "../features/devices/iphone-source.js";
import { deviceBridgesRoutes } from "../http/routes/device-bridges.js";
import { projectDir } from "../lib/config.js";

const failed = (what) => (error) =>
  console.error(`AgentPier could not ${what}: ${error?.code || "unknown error"}`);

// An audit row never fails what it records. It names the bridge by its id only:
// never its token, a code or its name.
function audit(services, action, bridgeId, source) {
  try {
    services.audit?.append({
      action,
      resourceType: "device-bridge",
      resourceId: bridgeId,
      source,
      outcome: "success",
    });
  } catch (error) {
    failed("audit a device bridge change")(error);
  }
}

// An Apple team id as Xcode lists it.
const TEAM_ID = /^[A-Z0-9]{10}$/;
// The team a Mac answered, bounded as its hello's (bridge-hello.js), or null.
const teamOf = (value) =>
  value && typeof value.id === "string" && TEAM_ID.test(value.id)
    ? {
        id: value.id,
        name: typeof value.name === "string" ? value.name.slice(0, 60) : null,
      }
    : null;

// From when the phones of `bridgeId` let it restart for an update (bridge-idle.js).
function idleAt(services, bridgeId) {
  const { devices, deviceScrcpy } = services;
  const activity = devices?.bridgeActivity?.(bridgeId) ?? [];
  return bridgeIdleAt({
    devices: activity.map((device) => ({
      ...device,
      helper: !!deviceScrcpy?.active?.(device.id),
    })),
    ...(Number.isFinite(devices?.busyMs) && { busyMs: devices.busyMs }),
  });
}

/**
 * The device bridges of `services`. `config.deviceBridges` replaces what tests
 * replace: options of BridgeStore (`store`), BridgePairing (`pairing`) and BridgeHub
 * (`hub`), such as `now`, `timers` and `pingMs`, and `distDir`, the build the client
 * downloads come from (bridge-files.js; `dist/bridge/` by default), and `node`, the
 * pin of the bridges' own Node (bridge-node.js; AgentPier's own pin by default).
 */
export function createDeviceBridges(services) {
  const { config } = services;
  const options = config.deviceBridges ?? {};
  const changed = () => deviceBridgesChanged(services.live);
  const store = new BridgeStore({ dataDir: config.dataDir, ...options.store });
  const pairing = new BridgePairing({ store, changed, ...options.pairing });
  const files = bridgeFiles({
    distDir: options.distDir ?? path.join(projectDir, "dist", "bridge"),
    node: options.node,
  });
  const hub = new BridgeHub({
    store,
    changed,
    // The version a bridge reached at `origin` updates to: the bundle served there.
    target: (origin) => files.bundle(origin)?.hash ?? null,
    // The Node a bridge with its own Node updates to.
    node: () => files.node(),
    idle: (bridgeId) => idleAt(services, bridgeId),
    // A found phone names the device the owner added it as.
    deviceIdOf: (bridgeId, identity) =>
      services.devices?.store.phoneOf(bridgeId, identity)?.id ?? null,
    // A found simulator names the device it was added or created as.
    simulatorIdOf: (bridgeId, udid) =>
      services.devices?.store.simulatorOf(bridgeId, udid)?.id ?? null,
    // A found iPhone names the device the owner added it as.
    iphoneIdOf: (bridgeId, udid) =>
      services.devices?.store.iphoneOf(bridgeId, udid)?.id ?? null,
    ...options.hub,
  });
  // A bridge that waits to be idle for its update hears of it at the first change.
  services.devices?.onChanged(() => hub.offerUpdates());
  // The phones of the bridges become devices once the owner adds them
  // (devices/bridge-source.js); a found phone names its device in the topic.
  services.devices?.sources?.bridge?.attach?.({
    hub,
    bridges: store,
    phones: (bridgeId) =>
      services.devices.store
        .list()
        .filter(
          (record) =>
            record.source === "bridge" &&
            (bridgeId === undefined || record.bridge.id === bridgeId),
        ),
  });
  // The simulators of the Macs the same way (devices/simulator-source.js).
  services.devices?.sources?.simulator?.attach?.({
    hub,
    bridges: store,
    changed,
    // Records whose create left no udid: the Mac's list adopts or drops them.
    drafts: {
      creating: (id) => !!services.devices?.creating.has(id),
      settle: (id, udid) => services.devices.settleDraft(id, udid),
    },
    simulators: (bridgeId) =>
      services.devices.store
        .list()
        .filter(
          (record) =>
            record.kind === "simulator" &&
            (bridgeId === undefined || record.bridge.id === bridgeId),
        ),
  });
  // The iPhones plugged into the Macs the same way (devices/iphone-source.js).
  services.devices?.sources?.iphone?.attach?.({
    hub,
    bridges: store,
    iphones: (bridgeId) =>
      services.devices.store
        .list()
        .filter(
          (record) =>
            record.source === "iphone" &&
            (bridgeId === undefined || record.bridge.id === bridgeId),
        ),
  });
  services.devices?.onRemoved(() => changed());
  const kit = new PhoneKit({ dataDir: config.dataDir, changed, ...options.kit });
  const viewOf = (id) => hub.view().find((bridge) => bridge.id === id);
  // What the owner adds from what bridge `id` found (DeviceService#addFound).
  const add = async (id, source, identity, name) => {
    store.get(id);
    const device = await services.devices.addFound(source, {
      bridgeId: id,
      identity,
      name,
    });
    changed();
    return device;
  };
  // The link of bridge `id` when it serves iPhones. A team or an iPhone prepare goes
  // only to a bridge whose hello reports `ios-device`: one from before iPhones
  // knows neither field and would take an iPhone prepare for a simulator one.
  const iphoneLink = (id) => {
    const connection = hub.connection(id);
    if (!connection) throw deviceError("DEVICE_BRIDGE_OFFLINE");
    if (!connection.supported) throw deviceError("DEVICE_BRIDGE_OUTDATED");
    if (!connection.hello?.capabilities?.["ios-device"])
      throw deviceError("DEVICE_BRIDGE_IPHONE_UNAVAILABLE");
    return connection;
  };
  return {
    store,
    pairing,
    hub,
    files,
    kit,
    /** Fetches scrcpy's server for phones while a bridge is paired; never throws. */
    ensureKit: () => (store.list().length ? kit.ensure() : Promise.resolve()),
    /**
     * The owner adds phone `identity` of bridge `id` as a device (DeviceService
     * #addPhone), audited as `device.added`. Throws DEVICE_BRIDGE_NOT_FOUND (404).
     */
    async addPhone(id, { identity, name } = {}) {
      return add(id, "bridge", identity, name);
    },
    /**
     * The owner adds simulator `udid` of bridge `id` as a device (DeviceService
     * #addSimulator), audited as `device.added`. Throws DEVICE_BRIDGE_NOT_FOUND
     * (404).
     */
    async addSimulator(id, { udid, name } = {}) {
      return add(id, "simulator", udid, name);
    },
    /**
     * The owner adds iPhone `udid` plugged into the Mac of bridge `id` as a device
     * for use only (DeviceService#addFound "iphone"), audited as `device.added`.
     * Throws DEVICE_BRIDGE_NOT_FOUND (404).
     */
    async addIphone(id, { udid, name } = {}) {
      return add(id, "iphone", udid, name);
    },
    /**
     * The owner asks the Mac of bridge `id` to fetch WebDriverAgent again after a
     * failed download (SimulatorSource#prepare), or with `target: "iphone"` to
     * build the iPhones' UI driver again after a failed build (`ios.prepare {
     * target: "iphone" }`); resolves `{ wda }`. Throws DEVICE_BRIDGE_NOT_FOUND
     * (404), DEVICE_BRIDGE_OFFLINE, DEVICE_BRIDGE_OUTDATED,
     * DEVICE_BRIDGE_IOS_UNAVAILABLE, or for iPhones DEVICE_BRIDGE_IPHONE_UNAVAILABLE.
     */
    async prepareIos(id, { retry = false, target = "simulator" } = {}) {
      store.get(id);
      if (target === "iphone") {
        const connection = iphoneLink(id);
        try {
          return await connection.mux.request(
            { t: "ios.prepare", target: "iphone", ...(retry && { retry: true }) },
            { timeoutMs: IPHONE_REQUEST_MS.prepare },
          );
        } catch (error) {
          throw iphoneFailure(error);
        }
      }
      const source = services.devices?.sources?.simulator;
      if (!source)
        throw Object.assign(Error("DEVICE_BRIDGE_IOS_UNAVAILABLE"), {
          code: "DEVICE_BRIDGE_IOS_UNAVAILABLE",
          status: 409,
        });
      return source.prepare(id, { retry });
    },
    /**
     * The owner chooses the Apple team that signs the UI driver for the iPhones
     * plugged into the Mac of bridge `id` (`team`: an id Xcode lists there as a
     * paid team, or null for none): `ios.settings { team }`, after which the
     * bridge writes its config and tells its capability's new `team`, so the
     * topic follows. Audited as `device-bridge.ios-team-set` or `-cleared`;
     * resolves `{ team: { id, name } | null }`. Throws DEVICE_BRIDGE_NOT_FOUND
     * (404), DEVICE_BRIDGE_OFFLINE, DEVICE_BRIDGE_OUTDATED,
     * DEVICE_BRIDGE_IPHONE_UNAVAILABLE, and DEVICE_BRIDGE_TEAM_UNKNOWN for an id
     * that is malformed (never sent) or that Xcode on the Mac does not list.
     */
    async setIosTeam(id, team) {
      store.get(id);
      if (team !== null && !(typeof team === "string" && TEAM_ID.test(team)))
        throw deviceError("DEVICE_BRIDGE_TEAM_UNKNOWN");
      const connection = iphoneLink(id);
      let answer;
      try {
        answer = await connection.mux.request(
          { t: "ios.settings", team },
          { timeoutMs: IPHONE_REQUEST_MS.settings },
        );
      } catch (error) {
        throw iphoneFailure(error);
      }
      // A refusal of the one field asked is never taken as applied.
      if (answer?.refused?.team) throw iphoneFailure({ code: answer.refused.team });
      audit(
        services,
        team === null ? "device-bridge.ios-team-cleared" : "device-bridge.ios-team-set",
        id,
        "user",
      );
      return { team: teamOf(answer?.team) };
    },
    /**
     * The owner turns simulator apps on or off on the Mac of bridge `id`
     * (`ios.settings`: the bridge writes its config and tells its capability's new
     * `apps`, so the topic follows; a refusal of `apps` throws its code), audited as `device-bridge.simulator-apps-allowed`
     * or `-blocked`; resolves `{ apps }`. A Mac whose Xcode has a problem still
     * takes it. Throws DEVICE_BRIDGE_NOT_FOUND (404), DEVICE_BRIDGE_OFFLINE,
     * DEVICE_BRIDGE_OUTDATED or DEVICE_BRIDGE_IOS_UNAVAILABLE.
     */
    async setSimulatorApps(id, allowed) {
      store.get(id);
      const connection = hub.connection(id);
      if (!connection) throw deviceError("DEVICE_BRIDGE_OFFLINE");
      if (!connection.supported) throw deviceError("DEVICE_BRIDGE_OUTDATED");
      if (!connection.hello?.capabilities?.["ios-simulator"])
        throw deviceError("DEVICE_BRIDGE_IOS_UNAVAILABLE");
      let answer;
      try {
        answer = await connection.mux.request(
          { t: "ios.settings", apps: allowed === true },
          { timeoutMs: IOS_REQUEST_MS.settings },
        );
      } catch (error) {
        throw iosFailure(error);
      }
      // A Mac answers `refused: { <field>: code }` for a setting it did not apply;
      // with apps the only field asked, it fails instead, but a refusal is never
      // taken as applied.
      if (answer?.refused?.apps) throw iosFailure({ code: answer.refused.apps });
      const apps = answer?.apps === true;
      audit(
        services,
        apps
          ? "device-bridge.simulator-apps-allowed"
          : "device-bridge.simulator-apps-blocked",
        id,
        "user",
      );
      return { apps };
    },
    /** From when bridge `bridgeId` may restart for an update (bridge-idle.js). */
    idleAt: (bridgeId) => idleAt(services, bridgeId),
    /** What GET /api/devices/bridges and the topic carry. */
    view: () => ({ bridges: hub.view(), codes: pairing.openCodes(), kit: kit.status() }),
    /**
     * A computer claims a code (BridgePairing#claim). A re-paired computer's old
     * link, which still runs on the replaced token, closes with 4001.
     */
    claim(request) {
      const result = pairing.claim(request);
      if (result.replaced) hub.disconnect(result.bridgeId, CLOSE.replaced);
      kit.ensure();
      audit(
        services,
        result.replaced ? "device-bridge.replaced" : "device-bridge.paired",
        result.bridgeId,
        "system",
      );
      return result;
    },
    /**
     * The owner asks bridge `id` to update now (BridgeHub#requestUpdate), audited as
     * `device-bridge.update-requested`.
     */
    requestUpdate(id, { force = false } = {}) {
      const view = hub.requestUpdate(id, { force });
      audit(services, "device-bridge.update-requested", id, "user");
      return view;
    },
    rename(id, name) {
      store.rename(id, name);
      changed();
      return viewOf(id);
    },
    /**
     * Unpairs bridge `id`, by the owner or by the bridge itself (`by: "bridge"`):
     * the record goes (its id is never reused), the link closes with 4003 and every
     * phone, simulator and iPhone of the bridge is forgotten. The simulators stay
     * on the Mac, also those AgentPier created there (the owner deletes them in
     * Xcode). Before the link closes, the owner's unpairing asks a connected Mac to
     * remove AgentPier's UI driver from each iPhone added from it (`ios.forget`)
     * and waits for the answers, each bounded (IphoneSource#forgotten, 10 s); a Mac
     * that is away is not asked, and its iPhones keep the driver. Resolves once
     * unpaired; throws DEVICE_BRIDGE_NOT_FOUND (404).
     */
    async unpair(id, { by = "owner" } = {}) {
      store.get(id);
      if (by === "owner") {
        const iphone = services.devices?.sources?.iphone;
        const records = (services.devices?.store.onBridge(id) ?? []).filter(
          (record) => record.source === "iphone",
        );
        if (iphone?.forgotten)
          await Promise.all(records.map((record) => iphone.forgotten(record)));
      }
      store.remove(id);
      hub.disconnect(id, CLOSE.unpaired);
      hub.forget(id);
      services.devices?.sources?.simulator?.forget?.(id);
      services.devices?.sources?.iphone?.forget?.(id);
      try {
        services.devices?.forgetBridge(id);
      } catch (error) {
        failed("forget the devices of an unpaired device bridge")(error);
      }
      audit(services, "device-bridge.unpaired", id, by === "owner" ? "user" : "system");
      changed();
    },
    /** Every link closes with 1001 and the code timer stops. */
    close() {
      hub.close();
      pairing.close();
    },
  };
}

/** Sets `services.deviceBridges` and mounts the owner's routes. */
export function connectDeviceBridges(services, { mount }) {
  services.deviceBridges = createDeviceBridges(services);
  mount(deviceBridgesRoutes(services));
}

/** For a shutdown, before the devices stop: every bridge link closes. Never throws. */
export function shutdownDeviceBridges(services) {
  try {
    services.deviceBridges?.close();
  } catch (error) {
    failed("close the device bridge links")(error);
  }
}
