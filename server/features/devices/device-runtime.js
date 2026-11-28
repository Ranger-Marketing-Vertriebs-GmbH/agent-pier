import { SyncQueue } from "../../lib/sync-queue.js";

/*
 * What the device service (device-service.js) knows about one device in memory, and
 * how a device looks to everyone else: the view `GET /api/devices` answers and the
 * `devices` topic carries.
 */

/** The states in which a device holds a running slot. */
export const slots = Object.freeze(["starting", "running", "stopping"]);

/**
 * The runtime of the device of `record`:
 *
 * - `state`: `stopped`, `starting`, `running`, `stopping` or `failed`, with
 *   `failure: { code, at, reason? }` while it is `failed`
 * - `operation`: `reset` or `delete` while one is announced or runs
 * - `boot`: the AbortController of the boot in progress; a stop, reset or delete
 *   aborts it instead of waiting for the boot
 * - `queue` and `pending`: the device's own queue, and how many calls and operations
 *   run or wait on it
 * - `lastUse`, `viewers`, `hold`: what keeps the device from the idle stop and from
 *   being stopped for another (`hold`: device-access.js `ownerHold`)
 * - `requests`: the agents and sessions that ask the owner to take the device over,
 *   by caller key: `{ kind, id, name, reason, at, timer, context? }`
 * - `users`: the agents and sessions that used the device since this process
 *   started, by caller key, newest last: `{ kind, id, name, at }`
 * - `current`: `{ yield() }` while an adb call of an agent or a session runs; the
 *   owner's hold ends that call (device-service.js)
 * - `diskBytes`: its size as last measured, or null
 */
export function newRuntime(record) {
  return {
    state: "stopped",
    operation: null,
    failure: null,
    boot: null,
    lastUse: record.lastUsedAt,
    viewers: 0,
    hold: null,
    requests: new Map(),
    users: new Map(),
    current: null,
    queue: new SyncQueue(),
    pending: 0,
    diskBytes: null,
  };
}

/**
 * The failure of a device whose start or stop threw `error`: its stable code, or
 * `fallback`, the time, and the `reason` code a refusal carried (why devices are
 * unavailable, or that the adb port is another program's).
 */
export function failureOf(error, fallback, at) {
  const stable = (value) =>
    typeof value === "string" && /^DEVICES?_[A-Z0-9_]+$/.test(value);
  return {
    code: stable(error?.code) ? error.code : fallback,
    at,
    ...(stable(error?.reason) && { reason: error.reason }),
  };
}

/**
 * The view of one device.
 *
 * - `live`: the source still has a process for it. True in every slot state, and for
 *   a `failed` device whose stop did not end the process: such a device can be
 *   stopped again and still counts as running.
 * - `creator.gone`: the agent or session that created it no longer exists.
 * - `image.current`: false when a later release pinned another image (a reset moves
 *   the device to it).
 * - `diskBytes`: measured at start-up and after create, stop and reset.
 * - `hold`: `{ until, by }` while the owner holds the device (`held` says the same
 *   as a flag); `until` is when the lease ends without further input.
 * - `viewers`: how many visible views of the owner show the device now.
 * - `takeoverRequests`: `[{ kind, id, name, reason, at }]`, who asks the owner to
 *   take the device over, oldest first.
 * - `recentUsers`: `[{ kind, id, name, at }]`, the agents and sessions that used the
 *   device since AgentPier started, the latest first; `at` is refreshed at most
 *   once a minute per caller.
 */
export function deviceView(record, runtime, { live, gone, assignments, pinned }) {
  return {
    id: record.id,
    name: record.name,
    source: record.source,
    state: runtime.state,
    operation: runtime.operation,
    failure: runtime.failure,
    live,
    creator: { ...record.creator, gone },
    assignments,
    image: { id: record.image, current: record.image === pinned },
    diskBytes: runtime.diskBytes,
    held: !!runtime.hold,
    hold: runtime.hold ? { until: runtime.hold.until, by: runtime.hold.by } : null,
    viewers: runtime.viewers,
    takeoverRequests: [...runtime.requests.values()].map(
      ({ kind, id, name, reason, at }) => ({ kind, id, name, reason, at }),
    ),
    recentUsers: [...runtime.users.values()]
      .reverse()
      .map(({ kind, id, name, at }) => ({ kind, id, name, at })),
    createdAt: record.createdAt,
    lastUsedAt: runtime.lastUse,
  };
}
