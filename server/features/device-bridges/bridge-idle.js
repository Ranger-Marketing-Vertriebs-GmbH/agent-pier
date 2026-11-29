/*
 * Whether a device bridge is idle, so that AgentPier may tell it to update itself
 * (bridge-hub.js): an update restarts the client, and every channel on its link
 * fails then.
 *
 * A bridge is busy while any of its phones has
 * - the owner's hold (`held`: a takeover),
 * - a viewer of the owner's live view (`viewers`),
 * - calls running or waiting on its queue (`pending`, `current`),
 * - a helper session beside the queue (`helper`: a scrcpy video or control socket),
 * or was used less than `busyMs` (5 minutes) ago (`lastUse`). Grants are long-lived
 * and do not count: a phone assigned to an agent that does nothing is idle.
 */
export const BUSY_MS = 300_000;

/**
 * The time from which the bridge with `devices` is idle if nothing else happens:
 * at most `now` when it is idle now, a later time when only recent use keeps it busy,
 * and null while something else does (a change of the devices tells).
 */
export function bridgeIdleAt({ devices, busyMs = BUSY_MS }) {
  let at = -Infinity;
  for (const device of devices) {
    if (device.held || device.viewers > 0 || device.pending > 0) return null;
    if (device.current || device.helper) return null;
    if (Number.isFinite(device.lastUse)) at = Math.max(at, device.lastUse + busyMs);
  }
  return at;
}

/** Whether the bridge with `devices` is idle at `now`. */
export function bridgeIdle({ devices, now, busyMs = BUSY_MS }) {
  const at = bridgeIdleAt({ devices, busyMs });
  return at !== null && at <= now;
}
