// Android devices on `services`: the SDK installation, the emulator source and the
// device service, the sessions' and the agents' grants and the device actions, their
// live topics, audit rows, routes, start and shutdown.
import { deviceAgent } from "../features/assistants/agent-device-origin.js";
import {
  passAssignments,
  passedDevices,
} from "../features/assistants/member-device-passes.js";
import { AgentDeviceGrants } from "../features/devices/agent-device-grants.js";
import { AndroidSdk } from "../features/devices/android-sdk.js";
import { DeviceActions } from "../features/devices/device-actions.js";
import { announceDeviceHandBack } from "../features/devices/device-hand-back.js";
import { DeviceLiveView } from "../features/devices/device-live-view.js";
import { DeviceScrcpy } from "../features/devices/device-scrcpy.js";
import { DeviceTyping } from "../features/devices/device-typing.js";
import { DeviceService } from "../features/devices/device-service.js";
import { BridgeSource } from "../features/devices/bridge-source.js";
import { EmulatorSource } from "../features/devices/emulator-source.js";
import { IphoneSource } from "../features/devices/iphone-source.js";
import { SimulatorSource } from "../features/devices/simulator-source.js";
import {
  deviceInstallationChanged,
  devicesChanged,
} from "../features/devices/live-topics.js";
import { SessionDeviceGrants } from "../features/devices/session-device-grants.js";
import { attachDeviceWebSocket } from "../http/device-websocket.js";
import { attachBridgeWebSocket } from "../http/bridge-websocket.js";
import { connectDeviceBridges, shutdownDeviceBridges } from "./device-bridge-wiring.js";
import { agentDevicesRoutes } from "../http/routes/agent-devices.js";
import { devicesRoutes } from "../http/routes/devices.js";
import { sessionDevicesRoutes } from "../http/routes/session-devices.js";

/** The audit resource id of the SDK components, a `tool`. */
export const ANDROID_TOOL = "android-devices";
// How long a shutdown waits for a running SDK job after the devices stopped; a
// removal it interrupts is completed at the next start (AndroidSdk#recover).
const sdkCloseMs = 1500;

const failed = (what) => (error) =>
  console.error(`AgentPier could not ${what}: ${error?.code || "unknown error"}`);

// An audit row never fails what it records; the log names the error code only.
function append(audit, event) {
  try {
    audit?.append(event);
  } catch (error) {
    failed("audit an Android device change")(error);
  }
}

const sources = { owner: "user", session: "mcp", agent: "agent" };
// What DeviceService reports (`audit` option) as an audit row; never the device name.
function auditDevice(audit, { action, device, caller }) {
  const row = {
    "device.created": { action: "device.created", resourceType: "device" },
    "device.reset": { action: "device.reset", resourceType: "device" },
    "device.deleted": { action: "device.deleted", resourceType: "device" },
    "device.forgotten": { action: "device.forgotten", resourceType: "device" },
    "device.added": { action: "device.added", resourceType: "device" },
  }[action];
  if (!row) return;
  append(audit, {
    ...row,
    resourceId: device.id,
    ...(caller?.kind === "session" && caller.id ? { sessionId: caller.id } : {}),
    source: sources[caller?.kind] ?? "system",
    outcome: "success",
    details: { caller: caller?.kind },
  });
}

// A finished SDK job as an audit row: installed (or failed with its code), cancelled
// by the owner, or removed. A job a shutdown interrupted goes on at the next start
// and is recorded then.
function auditInstallation(audit, sdk, operation) {
  if (operation.shutdown) return;
  const { failure, terms } = sdk.settings();
  const cancelled = operation.kind === "install" && operation.controller.signal.aborted;
  const row =
    operation.kind === "remove"
      ? { action: "tool.deleted", resourceType: "tool" }
      : cancelled
        ? { action: "tool.cancelled", resourceType: "tool" }
        : { action: "tool.installed", resourceType: "tool" };
  const broken = !cancelled && !!failure;
  append(audit, {
    ...row,
    resourceId: ANDROID_TOOL,
    // An update to a later pin and the installer option's request run by themselves.
    source:
      operation.kind === "install" && (operation.updating || terms?.by === "installer")
        ? "system"
        : "user",
    outcome: broken ? "failure" : "success",
    details: broken ? { code: failure.code } : {},
  });
}

/**
 * The SDK and the device service on `services`; both signal their live topics on
 * every change and write their audit rows. `config.androidDevices` replaces what
 * tests replace: `manifest`, `host`, `problem`, `fetchImpl`, `run`, and further
 * options of EmulatorSource (`source`), DeviceService (`service`) and DeviceLiveView
 * (`view`). Nothing is read from the network or started here.
 *
 * Also returned: `grants`, the devices the owner assigned to coding sessions
 * (session-device-grants.js), which answer the service's permission checks, fill the
 * assignments of its view and say whether a session that created a device still
 * exists; `agentGrants`, the same for the owner's agents (agent-device-grants.js),
 * beside what a lead passes on to a member with a task
 * (assistants/member-device-passes.js); `actions`, what a session or agent does
 * with a device (device-actions.js); and `liveView`, the owner's view of a device
 * with the takeover (device-live-view.js).
 */
// The stored agent `id`: null once it is deleted, undefined while the agents
// cannot be read (the feature is off, or its store failed).
function storedAgent(services, id) {
  const store = services.assistants?.store;
  if (!store) return undefined;
  try {
    return store.getAssistant(id);
  } catch (error) {
    return error?.status === 404 ? null : undefined;
  }
}
export function createDevices(services) {
  const { config } = services;
  const { source = {}, service = {}, view = {}, ...shared } = config.androidDevices ?? {};
  // Further device sources beside the emulator (tests give phones of a bridge).
  const { sources: extraSources = {}, ...serviceOptions } = service;
  const { manifest, host } = shared;
  let devices = null;
  // The job whose end is still to be recorded.
  let job = null;
  const sdk = new AndroidSdk({
    dataDir: config.dataDir,
    ...shared,
    changed: () => {
      if (job && job !== sdk.operation) auditInstallation(services.audit, sdk, job);
      job = sdk.operation;
      deviceInstallationChanged(services.live);
      // Whether devices can run is part of the device view.
      devicesChanged(services.live);
    },
    inUse: () => !!devices?.inUse(),
    imagesInUse: () => devices?.imagesInUse() ?? [],
  });
  const emulator = new EmulatorSource({
    dataDir: config.dataDir,
    ...(manifest && { manifest }),
    ...(host && { host }),
    sdk,
    ...source,
  });
  // The phones of paired device bridges; the hub attaches itself later
  // (device-bridge-wiring.js), and the phone kit brings their scrcpy server.
  const bridge = new BridgeSource({ kit: () => services.deviceBridges?.kit ?? null });
  // The iOS Simulators of paired Macs, and the iPhones plugged into them; the hub
  // attaches itself later too.
  const simulator = new SimulatorSource();
  const iphone = new IphoneSource({
    forgetWaitMs: config.deviceBridges?.forgetWaitMs,
  });
  // A phone, and a simulator AgentPier found on a Mac, is granted for use only,
  // whatever the owner's form asked.
  const manageable = (id) => devices?.manageable(id) ?? true;
  const grants = new SessionDeviceGrants({ dataDir: config.dataDir, manageable });
  const agentGrants = new AgentDeviceGrants({
    dataDir: config.dataDir,
    manageable,
    agent: (id) => storedAgent(services, id),
    eligible: (agent) => deviceAgent(services, agent),
  });
  devices = new DeviceService({
    dataDir: config.dataDir,
    sdk,
    sources: { emulator, bridge, simulator, iphone, ...extraSources },
    changed: () => devicesChanged(services.live),
    audit: (entry) => auditDevice(services.audit, entry),
    creatorExists: (creator) =>
      creator.kind === "session"
        ? grants.exists(creator.id)
        : creator.kind !== "agent" || agentGrants.exists(creator.id),
    ...serviceOptions,
  });
  devices.registerGrants("session", (id) => grants.grantsOf(id));
  devices.registerAssignments("session", (id) => grants.assignmentsOf(id));
  devices.onRemoved((id) => grants.dropDevice(id));
  // An agent's devices: what the owner assigned to it, and what its lead passes on
  // to it with a task that is open right now.
  devices.registerGrants("agent", (id) => [
    ...agentGrants.grantsOf(id),
    ...passedDevices(services, id),
  ]);
  devices.registerAssignments("agent", (id) => [
    ...agentGrants.assignmentsOf(id),
    ...passAssignments(services, id),
  ]);
  devices.onRemoved((id) => agentGrants.dropDevice(id));
  // Who a device is assigned to is part of the device view.
  grants.onChange = () => devices.signal();
  agentGrants.onChange = () => devices.signal();
  // The helper on a device (scrcpy's server): the owner's video and typing through
  // the clipboard share its sessions.
  const scrcpy = new DeviceScrcpy({ devices, sdk });
  const typing = new DeviceTyping({ devices, scrcpy });
  const actions = new DeviceActions({ devices, dataDir: config.dataDir, typing });
  // The owner's view and takeover; who waited for a takeover hears of its end.
  const liveView = new DeviceLiveView({
    devices,
    scrcpy,
    typing,
    onHandBack: (event) => announceDeviceHandBack(services, event),
    ...view,
  });
  return { devices, sdk, grants, agentGrants, actions, liveView, scrcpy };
}

/**
 * At server start, each step on its own and none thrown: what the last process left
 * of an SDK job is settled, leftover device processes are stopped, and then a
 * pending installation or an update to a newer pin continues. On a host without the
 * SDK this reads two files and starts no process.
 */
export async function startDevices({ devices, androidSdk: sdk }) {
  try {
    sdk.recover();
  } catch (error) {
    failed("settle the Android SDK installation")(error);
  }
  await devices.start().catch(failed("start the Android devices"));
  try {
    sdk.resume();
  } catch (error) {
    failed("continue the Android SDK installation")(error);
  }
}

/**
 * Sets `services.devices`, `services.androidSdk`, `services.sessionDeviceGrants`,
 * `services.agentDeviceGrants`, `services.deviceActions`, `services.deviceScrcpy`,
 * `services.deviceLiveView` and `services.deviceBridges`, mounts the routes and,
 * once the server listens, runs startDevices.
 */
export function connectDevices(services, { mount, whenListening }) {
  const { devices, sdk, grants, agentGrants, actions, liveView, scrcpy } =
    createDevices(services);
  services.deviceScrcpy = scrcpy;
  services.devices = devices;
  services.androidSdk = sdk;
  services.sessionDeviceGrants = grants;
  services.agentDeviceGrants = agentGrants;
  services.deviceActions = actions;
  services.deviceLiveView = liveView;
  // The paired computers whose phones become devices (device-bridge-wiring.js).
  connectDeviceBridges(services, { mount });
  mount(devicesRoutes(services));
  mount(sessionDevicesRoutes(services));
  mount(agentDevicesRoutes(services));
  whenListening.push(() => startDevices(services));
  // scrcpy's server for phones, while a bridge is paired (phone-kit.js).
  whenListening.push(() => services.deviceBridges?.ensureKit());
}

/**
 * The WebSocket of the owner's device view (/api/devices/:id/stream,
 * http/device-websocket.js) on `server`, as `services.deviceWss`, and the link of
 * device bridges (/bridge/connect, http/bridge-websocket.js) as
 * `services.deviceBridgeWss`.
 */
export function attachDeviceView(server, services, { admit, effective }) {
  services.deviceWss = attachDeviceWebSocket(server, {
    live: () => services.deviceLiveView || null,
    login: services.identity,
    admit,
    effective,
  });
  services.deviceBridgeWss = attachBridgeWebSocket(server, {
    bridges: () => services.deviceBridges || null,
    effective,
  });
}

/**
 * For a shutdown: every device stops (at most 3 s, DeviceService#shutdown; what is
 * left then, the next start reclaims) and a running SDK job ends or is left to the
 * next start. Never throws.
 */
export async function shutdownDevices(services) {
  // The bridge links close first: nothing new reaches a phone while devices stop.
  shutdownDeviceBridges(services);
  // Every takeover ends without a note and every view closes, before the devices stop.
  try {
    services.deviceLiveView?.close();
  } catch (error) {
    failed("close the Android device views")(error);
  }
  // The helpers on the devices end before the devices do (bounded by their own
  // kill, a second).
  await services.deviceScrcpy?.close().catch(failed("end the device helpers"));
  await services.devices?.shutdown().catch(failed("stop the Android devices"));
  let timer;
  const bound = new Promise((resolve) => {
    timer = setTimeout(resolve, sdkCloseMs);
  });
  await Promise.race([
    Promise.resolve(services.androidSdk?.close()).catch(
      failed("stop the Android SDK installation"),
    ),
    bound,
  ]);
  clearTimeout(timer);
}
