// Per bridge Mac: simulators AgentPier created there, and simulators it knows that
// run at once (constants in stage 2; the bridge keeps the same limits itself). Pure,
// so the web app shows the same numbers (web/features/devices/bridges/).
export const SIMULATOR_LIMITS = Object.freeze({ created: 5, running: 3 });

/**
 * How many simulators AgentPier created on one Mac, counted as the bridge counts
 * them (its own created list): the union of what the Mac lists as created
 * (`listed`: `[{ udid, created, deviceId? }]`, the topic's or the hub's) and the
 * owned devices on that Mac (`owned`: `[{ id, udid }]`; a draft whose create has
 * not named its udid yet counts as one of its own). A created simulator that is not
 * added (an earlier pairing, a record forgotten since) counts too.
 */
export function createdOnMac({ owned = [], listed = [] }) {
  const ids = new Set(owned.map((device) => device.id));
  const udids = new Set(owned.map((device) => device.udid).filter(Boolean));
  const others = listed.filter(
    (simulator) =>
      simulator?.created === true &&
      !udids.has(simulator.udid) &&
      !(simulator.deviceId && ids.has(simulator.deviceId)),
  );
  return owned.length + others.length;
}

// The states in which a simulator holds one of its Mac's running slots.
const SLOTS = new Set(["starting", "running", "stopping"]);

/**
 * Which of its Mac's limits `intent` ("create" or "start") on simulator `record`
 * would pass, as its code, or null: DEVICE_LIMIT_TOTAL when the Mac has
 * SIMULATOR_LIMITS.created simulators AgentPier created (createdOnMac, with
 * `listed`, what the Mac lists), DEVICE_LIMIT_RUNNING when `running` of the ones
 * AgentPier knows hold a slot. `devices` are every simulator record with its state
 * (device-create.js sourceDevices).
 */
export function simulatorLimit(record, intent, { devices = [], listed = [] } = {}) {
  const place = record.bridge.id;
  const here = devices.filter(
    (device) => device.record.bridge?.id === place && device.record.id !== record.id,
  );
  if (intent === "create") {
    const owned = here
      .filter((device) => device.record.owned)
      .map(({ record: own }) => ({ id: own.id, udid: own.bridge.identity }));
    return createdOnMac({ owned, listed }) >= SIMULATOR_LIMITS.created
      ? "DEVICE_LIMIT_TOTAL"
      : null;
  }
  return here.filter((device) => SLOTS.has(device.state)).length >=
    SIMULATOR_LIMITS.running
    ? "DEVICE_LIMIT_RUNNING"
    : null;
}
