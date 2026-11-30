import {
  SIMULATOR_LIMITS,
  createdOnMac,
} from "../../../../server/features/devices/simulator-limits.js";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";

// What the Devices page shows of a paired Mac's iOS Simulators: its hello's
// `ios-simulator` capability (server/features/device-bridges/bridge-hello.js) and
// the simulators it found (the topic's `simulators`, bridge-simulators.js). Pure,
// so every state is tested without a browser (tests/unit/bridge-view.test.js).

export { SIMULATOR_LIMITS };
const simulatorStates = ["booted", "shutdown", "booting", "shutting-down"];
// The devices that hold a running slot on their Mac (SimulatorSource#admit).
const slots = ["starting", "running", "stopping"];
// What the owner runs on that Mac to turn simulator apps on or off (client/main.js
// `ios`); they are on unless turned off there.
export const SIMULATOR_APPS_ON_COMMAND = "agentpier-device-bridge ios apps on";
export const SIMULATOR_APPS_OFF_COMMAND = "agentpier-device-bridge ios apps off";

const capabilityOf = (bridge) => bridge?.capabilities?.["ios-simulator"] ?? null;

/**
 * Whether and how `bridge` serves iOS Simulators: `{ state, code, xcode, runtimes,
 * wda, apps }`. `state` is "none" (not a Mac with the capability), "problem" (Xcode
 * cannot run them, `code` says why) or "ready"; `wda` is the capability's
 * `{ version, state, problem }` of WebDriverAgent, `apps` whether the owner allowed
 * simulator apps on that Mac.
 */
export function iosStatus(bridge) {
  const ios = capabilityOf(bridge);
  if (!ios) return { state: "none", code: null };
  return {
    state: ios.problem ? "problem" : "ready",
    code: ios.problem ?? null,
    xcode: ios.xcode ?? null,
    runtimes: Array.isArray(ios.runtimes) ? ios.runtimes : [],
    deviceTypes: Array.isArray(ios.deviceTypes) ? ios.deviceTypes : [],
    wda: ios.wda ?? { version: null, state: "absent", problem: null },
    apps: ios.apps === true,
  };
}

/** The text of an iOS problem `code`; an unknown code shows itself. */
export function iosProblemText(code) {
  if (typeof code !== "string" || !code) return "";
  return copy.bridges.ios.problems[code] ?? copy.unknownCode(code);
}

/**
 * How many simulators of `bridge` AgentPier created and runs (`devices`: the list).
 * Created counts as the bridge does (createdOnMac): its owned devices, drafts
 * included, and the simulators the Mac lists as created that are not added.
 */
export function simulatorCounts(bridge, devices = []) {
  const here = (Array.isArray(devices) ? devices : []).filter(
    (device) =>
      device?.kind === "simulator" &&
      device.place?.kind === "bridge" &&
      device.place.id === bridge?.id,
  );
  return {
    created: createdOnMac({
      owned: here
        .filter((device) => device.owned === true)
        .map((device) => ({ id: device.id, udid: null })),
      listed: Array.isArray(bridge?.simulators) ? bridge.simulators : [],
    }),
    running: here.filter((device) => slots.includes(device.state)).length,
  };
}

/**
 * The iOS part of a computer's row, or null for a computer without iOS Simulators:
 * `{ line, problem, wda, apps, limits, create, empty }`. `line` says whether they can
 * run (with the Xcode and iOS versions), or that the Mac is offline (what its last
 * hello said is not current then); `problem` is why not (an alert); `wda` is the
 * UI driver's state `{ text, alert, retry }` (`retry`: its download failed and may
 * be tried again); `apps` `{ allowed, text, command, warning }` (the command only
 * while they are off); `limits` the Mac's counts in words; `create` whether a new
 * simulator can be made there now (online, ready, below the limit); `empty` what
 * an empty found list says (New simulator only where it is offered).
 */
export function iosRowView(bridge, devices = []) {
  const status = iosStatus(bridge);
  if (status.state === "none") return null;
  const { ios: text } = copy.bridges;
  const counts = simulatorCounts(bridge, devices);
  const base = {
    limits: text.limits(
      counts.created,
      SIMULATOR_LIMITS.created,
      counts.running,
      SIMULATOR_LIMITS.running,
    ),
  };
  const away = { wda: null, apps: null, create: false, problem: "" };
  if (bridge?.online !== true) return { ...base, ...away, line: text.offline, empty: "" };
  if (status.state === "problem")
    return {
      ...base,
      empty: "",
      line: text.unavailable,
      problem: iosProblemText(status.code),
      wda: null,
      apps: null,
      create: false,
    };
  const runtimes = status.runtimes
    .map((runtime) => runtime.name || runtime.version)
    .filter(Boolean)
    .join(", ");
  const xcode = status.xcode?.version ?? "";
  const { wda } = status;
  const create =
    status.runtimes.length > 0 &&
    status.deviceTypes.length > 0 &&
    counts.created < SIMULATOR_LIMITS.created;
  const wdaProblem = wda.problem ?? (wda.state === "failed" ? "WDA_FAILED" : null);
  return {
    ...base,
    line: text.ready(xcode, runtimes),
    problem: "",
    wda: wdaProblem
      ? {
          text: text.wda[wdaProblem] ?? copy.unknownCode(wdaProblem),
          alert: true,
          // A failed download is fetched again only when asked (POST …/ios/prepare).
          retry: wdaProblem === "WDA_DOWNLOAD_FAILED" && bridge.online === true,
        }
      : {
          text:
            wda.state === "ready"
              ? text.wda.ready(wda.version ?? "")
              : wda.state === "downloading"
                ? text.wda.downloading
                : text.wda.absent,
          alert: false,
          retry: false,
        },
    apps: status.apps
      ? {
          allowed: true,
          text: text.appsOn,
          note: text.appsNote,
          command: SIMULATOR_APPS_OFF_COMMAND,
          commandLabel: text.appsOffCommand,
        }
      : {
          allowed: false,
          text: text.appsOff,
          note: "",
          command: SIMULATOR_APPS_ON_COMMAND,
          commandLabel: text.appsOnCommand,
        },
    create,
    empty: create ? copy.bridges.simulators.empty : copy.bridges.simulators.emptyXcode,
  };
}

/**
 * The view of a simulator `bridge` found: `{ label, sub, added, addable, reason,
 * created }`. One that is not added yet and whose runtime is installed can be
 * added; `created` says the bridge made it for AgentPier. `devices` is the device
 * list, to name the device a simulator was added as.
 */
export function foundSimulatorView(simulator, devices = []) {
  const { simulators: text } = copy.bridges;
  const state = simulatorStates.includes(simulator?.state) ? simulator.state : "shutdown";
  const created = simulator?.created === true;
  const sub = [
    simulator?.deviceType?.name,
    simulator?.runtime?.name,
    text.states[state],
    created ? text.created : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const device = simulator?.deviceId
    ? (Array.isArray(devices) ? devices : []).find(
        (entry) => entry.id === simulator.deviceId,
      )
    : null;
  const label = String(simulator?.name || simulator?.udid || "");
  const available = simulator?.available !== false;
  return {
    label,
    sub,
    created,
    added: simulator?.deviceId ? text.added(device?.name ?? label) : "",
    addable: !simulator?.deviceId && available,
    reason: simulator?.deviceId || available ? "" : text.unavailable,
  };
}

/** The name a found simulator gets by default: its name on the Mac. */
export const defaultSimulatorName = (simulator) =>
  String(simulator?.name || "").slice(0, 40);

/**
 * The Macs a simulator can be created on now (`bridges`, each with its iOS row
 * view's `create`), and what the New simulator dialog offers on `bridge`:
 * `{ deviceTypes, runtimes, deviceType, runtime }`, the defaults as the server
 * picks them (SimulatorSource#placement): the first iPhone type and the newest
 * runtime the Mac lists.
 */
export const creatableMacs = (bridges, devices = []) =>
  (Array.isArray(bridges) ? bridges : []).filter(
    (bridge) => iosRowView(bridge, devices)?.create === true,
  );

/**
 * The Mac New simulator creates on: `chosen` (an id) among `macs` (the ones that can
 * take one now), else the first of them. A chosen Mac that is no longer among them
 * is never swapped for another: `{ mac: null, reason }` says why (`all`: every
 * paired computer, to name it).
 */
export function createTarget(macs, chosen, all = macs) {
  const list = Array.isArray(macs) ? macs : [];
  if (!chosen) return { mac: list[0] ?? null, reason: "" };
  const mac = list.find((entry) => entry.id === chosen);
  if (mac) return { mac, reason: "" };
  const name =
    (Array.isArray(all) ? all : []).find((entry) => entry.id === chosen)?.name ?? "";
  return { mac: null, reason: copy.createSimulatorDialog.gone(name) };
}

export function simulatorChoices(bridge) {
  const status = iosStatus(bridge);
  const deviceTypes = status.deviceTypes ?? [];
  const runtimes = status.runtimes ?? [];
  return {
    deviceTypes,
    runtimes,
    deviceType: (deviceTypes.find((type) => type.family === "iPhone") ?? deviceTypes[0])
      ?.id,
    runtime: runtimes[0]?.id,
  };
}

/**
 * What unpairing `bridge` means for its simulators, by name: `devices` (its
 * simulators that are devices here, forgotten) and `created` (the ones AgentPier
 * created on that Mac, which stay there): the owned devices and the created
 * simulators the Mac lists that are not added.
 */
export function unpairSimulators(bridge, devices = []) {
  const here = (Array.isArray(devices) ? devices : []).filter(
    (device) =>
      device?.kind === "simulator" &&
      device.place?.kind === "bridge" &&
      device.place.id === bridge?.id,
  );
  const listed = Array.isArray(bridge?.simulators) ? bridge.simulators : [];
  const created = [
    ...here.filter((device) => device.owned === true).map((device) => device.name),
    ...listed
      .filter((simulator) => simulator.created === true && !simulator.deviceId)
      .map((simulator) => simulator.name),
  ];
  return {
    devices: here.map((device) => device.name),
    created: [...new Set(created)],
  };
}

/**
 * The first simulator a computer found that can be added (`{ bridge, simulator }`),
 * or null, for ⌘K "Add simulator".
 */
export function firstAddableSimulator(bridges, devices = []) {
  for (const bridge of Array.isArray(bridges) ? bridges : [])
    for (const simulator of Array.isArray(bridge.simulators) ? bridge.simulators : [])
      if (foundSimulatorView(simulator, devices).addable) return { bridge, simulator };
  return null;
}
