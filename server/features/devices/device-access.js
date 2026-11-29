/*
 * Who may do what with a device. A caller is `{ kind: "owner" }`, `{ kind:
 * "session", id }` or `{ kind: "agent", id }`. The owner may do everything; a
 * creator may use and manage its own device; anyone else needs a grant, which the
 * features that assign devices (sessions, agents, team members) answer through a
 * registered resolver. `manage` is the permission to reset and delete, which nobody
 * but the owner has for a phone or a simulator AgentPier found on a Mac
 * (`manageable`); the creator of a simulator has it for its own. While the owner holds a device (`ownerHold`),
 * nobody else acts on it.
 *
 * A caller may carry `admit()`: the device service calls it when the caller's turn
 * on a device comes, after the grant was checked again, and a throw refuses the
 * call. An agent's call asks there whether the run it belongs to may still use
 * devices (assistants/agent-devices.js).
 */
const kinds = ["session", "agent"];

/**
 * Whether a grant may let anyone reset and delete the device of `record`: not a
 * phone, and not a simulator that AgentPier did not create (`owned: false`); both
 * are the owner's own and are only ever forgotten.
 */
export const manageable = (record) =>
  record.kind !== "phone" && !(record.kind === "simulator" && record.owned !== true);
const none = Object.freeze({ use: false, manage: false });
const all = Object.freeze({ use: true, manage: true });

// A resolver or lister of another feature must not break the device list.
function ask(callbacks, argument) {
  return callbacks.flatMap((callback) => {
    try {
      return callback(argument) || [];
    } catch {
      return [];
    }
  });
}

export class DeviceAccess {
  constructor() {
    this.resolvers = { session: [], agent: [] };
    this.listers = [];
  }
  /** `resolver(callerId) -> [{ deviceId, manage }]` for callers of `kind`. */
  registerGrants(kind, resolver) {
    if (!kinds.includes(kind)) throw TypeError("Grants are for sessions or agents.");
    this.resolvers[kind].push(resolver);
  }
  /** `lister(deviceId) -> [{ kind, id, name, manage }]`, shown in the device list. */
  registerAssignments(kind, lister) {
    if (!kinds.includes(kind)) throw TypeError("Assignments are for sessions or agents.");
    this.listers.push(lister);
  }
  /** Everyone device `id` is assigned to. */
  assignments(id) {
    return ask(this.listers, id);
  }
  /** `{ use, manage }` of `caller` for the device of `record`. */
  permission(caller, record) {
    if (caller?.kind === "owner") return { ...all };
    if (!kinds.includes(caller?.kind) || !caller.id) return { ...none };
    if (record.creator.kind === caller.kind && record.creator.id === caller.id)
      return { ...all };
    const granted = ask(this.resolvers[caller.kind], caller.id).filter(
      (grant) => grant.deviceId === record.id,
    );
    return {
      use: granted.length > 0,
      manage: manageable(record) && granted.some((grant) => grant.manage),
    };
  }
}

/** The key of a caller in the maps a device keeps of its users. */
export const callerKey = (caller) => `${caller.kind}:${caller.id}`;
// How many callers a device remembers as waiting for it, asking for a takeover or
// having used it; the oldest goes first.
const remembered = 20;
/**
 * Notes `caller` in `map` (newest last, at most `remembered`) with `extra`.
 * `caller.context` is kept as it is: what the caller's own feature needs to reach
 * it later (an agent's chat), which nothing here reads.
 */
export function remember(map, caller, extra = {}) {
  const key = callerKey(caller);
  const context = caller.context ?? map.get(key)?.context;
  map.delete(key);
  map.set(key, {
    kind: caller.kind,
    id: caller.id,
    name: typeof caller.name === "string" ? caller.name.slice(0, 100) : "",
    ...(context && { context }),
    ...extra,
  });
  while (map.size > remembered) map.delete(map.keys().next().value);
}

/**
 * The owner's hold on a device, kept in `runtime.hold` for `ms`: while it is there,
 * other callers are refused. `runtime.hold` is `{ until, by, waiting, end(reason) }`:
 * `by` names who holds (a login session of the owner's, never its token), and
 * `waiting` the agents and sessions that asked for this takeover or were refused
 * during it, who hear of its end. Returns `{ release(reason), extend(ms), until }`.
 *
 * A new hold replaces an earlier one, whose handle then does nothing; it takes the
 * earlier one's waiting callers over, and the callers of `runtime.requests` (the
 * takeovers asked for, DeviceRegistry#requestTakeover), which are answered by it.
 * `onEnd(reason, waiting)` hears the end of this hold: "released" (or the reason
 * `release` was given), "timeout" when `ms` passed, "removed" when the device was
 * deleted, and "replaced" (with nobody waiting) when a new hold took its place.
 * `changed()` hears every change.
 */
export function ownerHold(
  runtime,
  ms,
  { now, timers, changed, by = "owner", onEnd = null },
) {
  const earlier = runtime.hold;
  const waiting = new Map(earlier?.waiting);
  for (const request of runtime.requests?.values() ?? []) {
    timers.clearTimeout(request.timer);
    remember(waiting, request);
  }
  runtime.requests?.clear();
  const hold = { until: now() + ms, timer: null, by, waiting, end: null };
  const end = (reason) => {
    if (runtime.hold !== hold) return;
    timers.clearTimeout(hold.timer);
    runtime.hold = null;
    changed();
    onEnd?.(reason, [...hold.waiting.values()]);
  };
  hold.end = end;
  const arm = () => {
    timers.clearTimeout(hold.timer);
    hold.timer = timers.setTimeout(() => end("timeout"), Math.max(0, hold.until - now()));
    hold.timer?.unref?.();
  };
  if (earlier) {
    timers.clearTimeout(earlier.timer);
    earlier.replaced?.();
  }
  hold.replaced = () => onEnd?.("replaced", []);
  runtime.hold = hold;
  arm();
  changed();
  return {
    release: (reason = "released") => end(reason),
    extend: (more) => {
      if (runtime.hold !== hold) return;
      hold.until = now() + more;
      arm();
      changed();
    },
    get until() {
      return hold.until;
    },
  };
}
