/*
 * The iOS Simulators a device bridge on a Mac found (its `{ t: "simulators", list }`
 * message, client/ios/simulator-tracker.js), as AgentPier keeps them: bounded
 * strings and known shapes only, at most 64. A simulator is
 *
 *   { udid, name, state: "booted" | "shutdown" | "booting" | "shutting-down",
 *     available, runtime: { id, name }, deviceType: { id, name }, created }
 *
 * `created`: the bridge made it for AgentPier (it alone may erase and delete it).
 * A found simulator is not a device: the owner adds it (or AgentPier creates one),
 * and only then is it offered.
 */
export const SIMULATOR_UDID = /^[0-9A-F-]{36}$/;
const STATES = ["booted", "shutdown", "booting", "shutting-down"];
const RUNTIME_ID = /^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[\w.-]{1,40}$/;
const DEVICE_TYPE_ID = /^com\.apple\.CoreSimulator\.SimDeviceType\.[\w.-]{1,100}$/;
const MAX_SIMULATORS = 64;

const text = (value, length) => (typeof value === "string" ? value.slice(0, length) : "");
const named = (value, pattern) =>
  value &&
  typeof value === "object" &&
  typeof value.id === "string" &&
  pattern.test(value.id)
    ? { id: value.id, name: text(value.name, 60) }
    : null;

/** The valid simulators of a `simulators` message; anything malformed is left out. */
export function simulatorList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const simulators = [];
  for (const entry of list) {
    if (simulators.length >= MAX_SIMULATORS) break;
    if (!entry || typeof entry !== "object") continue;
    const { udid, state } = entry;
    if (typeof udid !== "string" || !SIMULATOR_UDID.test(udid) || seen.has(udid))
      continue;
    if (!STATES.includes(state) || typeof entry.name !== "string" || !entry.name)
      continue;
    const runtime = named(entry.runtime, RUNTIME_ID);
    const deviceType = named(entry.deviceType, DEVICE_TYPE_ID);
    if (!runtime || !deviceType) continue;
    seen.add(udid);
    simulators.push({
      udid,
      name: text(entry.name, 100),
      state,
      available: entry.available === true,
      runtime,
      deviceType,
      created: entry.created === true,
    });
  }
  return simulators;
}

/** What the owner sees of a found simulator, with the device it was added as. */
export function simulatorView(simulator, deviceId) {
  return { ...simulator, deviceId: deviceId ?? null };
}
