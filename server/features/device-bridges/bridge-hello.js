/*
 * What AgentPier keeps of a device bridge's hello (bridge-hub.js): bounded strings
 * and known shapes only, so whatever a bridge sends, the view and the devices see
 * values of the expected kind and size.
 *
 * Capabilities:
 * - `android: { adb: { version, origin } | null, problem }` (client/android.js).
 * - `"ios-simulator": { xcode: { version, build } | null, runtimes: [{ id, name,
 *   version }], deviceTypes: [{ id, name, family }], wda: { version, state },
 *   problem }` (client/ios/ios.js), only from a Mac; `wda` is `{ version, state,
 *   problem }`. At most 8 runtimes and 40
 *   device types, iPhone and iPad only; `apps`: the owner allowed on the Mac that
 *   apps are installed and launched (client/ios/ios.js); what is over a bound or malformed is
 *   dropped. `wda.state` is absent, downloading, ready or failed, its problem
 *   WDA_DOWNLOAD_FAILED or WDA_FAILED. A
 *   problem AgentPier does not know is kept as null.
 * A capability the bridge does not report is null, and so is `ios-simulator` from
 * a bridge whose hello does not name macOS (`os: "darwin"`); the hub then keeps no
 * simulators for it either.
 */
export const IOS_PROBLEMS = Object.freeze([
  "XCODE_MISSING",
  "XCODE_LICENSE",
  "XCODE_FIRST_LAUNCH",
  "NO_RUNTIME",
  "SIMCTL_FAILED",
  "IOS_SETUP_FAILED",
]);
// Why WebDriverAgent cannot serve a Mac's simulator screens (client/ios/wda-setup.js);
// the simulators themselves are still served.
export const WDA_PROBLEMS = Object.freeze(["WDA_DOWNLOAD_FAILED", "WDA_FAILED"]);
const WDA_STATES = ["absent", "downloading", "ready", "failed"];
const FAMILIES = ["iPhone", "iPad"];
export const MAX_IOS_RUNTIMES = 8;
export const MAX_IOS_DEVICE_TYPES = 40;
const RUNTIME_ID = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[\w.-]{1,40}$/;
const DEVICE_TYPE_ID = /^com\.apple\.CoreSimulator\.SimDeviceType\.[\w.-]{1,100}$/;

const short = (value, length = 40) =>
  typeof value === "string" ? value.slice(0, length) : null;
const version = (value) =>
  typeof value === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(value) ? value : null;
export const sha = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : null;
export const code = (value) =>
  typeof value === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ? value : null;
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
const list = (value, max, shape) =>
  (Array.isArray(value) ? value : [])
    .map((entry) => shape(object(entry)))
    .filter(Boolean)
    .slice(0, max);
const dotted = (value) =>
  typeof value === "string" && /^\d{1,3}(?:\.\d{1,3}){0,3}$/.test(value) ? value : null;

function androidSummary(android) {
  if (Object.keys(android).length === 0) return null;
  const adb = object(android.adb);
  return {
    adb:
      typeof adb.version === "string"
        ? {
            version: short(adb.version),
            origin: ["system", "bundled"].includes(adb.origin) ? adb.origin : null,
          }
        : null,
    problem: code(android.problem),
  };
}

function iosSummary(ios) {
  if (Object.keys(ios).length === 0) return null;
  const xcode = object(ios.xcode);
  const wda = object(ios.wda);
  return {
    xcode:
      dotted(xcode.version) && /^\w{1,20}$/.test(xcode.build ?? "")
        ? { version: xcode.version, build: xcode.build }
        : null,
    runtimes: list(ios.runtimes, MAX_IOS_RUNTIMES, (entry) =>
      typeof entry.id === "string" && RUNTIME_ID.test(entry.id) && dotted(entry.version)
        ? { id: entry.id, name: short(entry.name, 60) ?? "", version: entry.version }
        : null,
    ),
    deviceTypes: list(ios.deviceTypes, MAX_IOS_DEVICE_TYPES, (entry) =>
      typeof entry.id === "string" &&
      DEVICE_TYPE_ID.test(entry.id) &&
      FAMILIES.includes(entry.family)
        ? { id: entry.id, name: short(entry.name, 60) ?? "", family: entry.family }
        : null,
    ),
    wda: {
      version: short(wda.version, 20),
      state: WDA_STATES.includes(wda.state) ? wda.state : "absent",
      problem: WDA_PROBLEMS.includes(wda.problem) ? wda.problem : null,
    },
    // The owner allowed on the Mac that apps are installed and launched.
    apps: ios.apps === true,
    problem: IOS_PROBLEMS.includes(ios.problem) ? ios.problem : null,
  };
}

const CAPABILITIES = {
  android: androidSummary,
  // Simulators run on a Mac only.
  "ios-simulator": (ios, { os }) => (os === "darwin" ? iosSummary(ios) : null),
};

/** The capabilities AgentPier keeps of what a bridge on system `os` reported. */
export function capabilitiesSummary(capabilities, { os = null } = {}) {
  const given = object(capabilities);
  return Object.fromEntries(
    Object.entries(CAPABILITIES).map(([key, summary]) => [
      key,
      summary(object(given[key]), { os }),
    ]),
  );
}

/**
 * The capabilities after a `{ t: "capabilities" }` message: each side of the
 * bridge (Android, iOS) tells only its own, so a key the message does not name
 * keeps what it was.
 */
export function capabilitiesUpdate(previous, capabilities, { os = null } = {}) {
  const given = object(capabilities);
  const next = capabilitiesSummary(given, { os });
  return Object.fromEntries(
    Object.keys(CAPABILITIES).map((key) => [
      key,
      Object.hasOwn(given, key) ? next[key] : (previous?.[key] ?? null),
    ]),
  );
}

/** What the hub keeps of a hello. */
export function helloSummary(message) {
  const update = object(message.update);
  return {
    protocol: message.protocol,
    hash: sha(message.hash),
    url: short(message.url, 300),
    os: short(message.os),
    arch: short(message.arch),
    node: short(message.node),
    privateNode: message.privateNode === true,
    autoUpdate: typeof message.autoUpdate === "boolean" ? message.autoUpdate : null,
    update: {
      state:
        typeof update.state === "string" && /^[a-z-]{1,20}$/.test(update.state)
          ? update.state
          : null,
      failedHash: sha(update.failedHash),
      failedNode: version(update.failedNode),
      nodeRefused:
        version(object(update.nodeRefused).version) !== null
          ? {
              version: version(update.nodeRefused.version),
              code: code(update.nodeRefused.code),
            }
          : null,
    },
    capabilities: capabilitiesSummary(message.capabilities, { os: message.os }),
  };
}
