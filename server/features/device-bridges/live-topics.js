// The live topic of device bridges, owner only. `devices.bridges` carries the value
// GET /api/devices/bridges answers: every paired bridge with whether it is online and
// what its last hello said, and the open pairing codes (their ids and expiry, never a
// code). It is signalled on a claim, a link that said hello or ended, a rename, an
// unpair and when a code runs out (BridgePairing keeps one timer for the next
// expiry). Nothing is sampled.
const owner = (principal) => principal?.role === "owner";

/** The `devices.bridges` topic definition for LiveHub#define. */
export function deviceBridgesTopic(services) {
  return {
    name: "devices.bridges",
    mode: "state",
    authorize: owner,
    scopeKey: () => "owner",
    read: () => services.deviceBridges.view(),
  };
}

export const deviceBridgesChanged = (hub) => hub?.invalidate("devices.bridges");
