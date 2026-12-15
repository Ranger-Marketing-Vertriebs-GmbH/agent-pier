import { isOwnerInteractiveSession } from "./owner-sessions.js";
import { HOOK_POINTS, hookPoint } from "./hook-points.js";
import { matches, selectsProject } from "./mod-applicability.js";
import { modSessionProjectId } from "./mod-host-api.js";

const FILTER_TIMEOUT_MS = 1000;
const FILTER_TOTAL_MS = 3000;
const EVENT_TIMEOUT_MS = 10_000;
const MAX_IN_FLIGHT = 8;
const LOG_INTERVAL_MS = 60_000;

const plain = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

/**
 * Delivers AgentPier's hook points to mod processes (docs/mods.md): `emit` for events,
 * `filter` for values a mod may change or veto. Core code reaches it as
 * `services.hooks`. A slow, crashed or misbehaving mod never blocks or changes core
 * behaviour: every delivery is bounded, a failure leaves the value as it was, and
 * nothing here throws into the caller.
 */
export function createModHooks(
  services,
  {
    store,
    supervisor,
    log,
    enabledGlobally,
    now = Date.now,
    filterTimeoutMs = FILTER_TIMEOUT_MS,
    filterTotalMs = FILTER_TOTAL_MS,
    eventTimeoutMs = EVENT_TIMEOUT_MS,
  },
) {
  const inFlight = new Map(); // mod id -> running event deliveries
  const dropped = new Map(); // mod id\npoint -> events dropped since the last log line
  const lastLog = new Map(); // mod id\npoint -> { at, suppressed }
  const versionNotes = new Map(); // mod id -> keys already logged for this activation

  // At most one line per mod and point per minute, counting what it held back.
  function report(modId, point, message) {
    const key = `${modId}\n${point}`;
    const entry = lastLog.get(key);
    const time = now();
    if (entry && time - entry.at < LOG_INTERVAL_MS) {
      entry.suppressed += 1;
      return;
    }
    const more = entry?.suppressed
      ? ` (${entry.suppressed} more in the last minute not logged)`
      : "";
    lastLog.set(key, { at: time, suppressed: 0 });
    try {
      log(modId, `hook ${point}: ${message}${more}`);
    } catch {
      // The mod may be gone.
    }
  }

  const describe = (error) =>
    `${typeof error?.code === "string" ? `${error.code}: ` : ""}${String(
      error?.message ?? error,
    )
      .replace(/\s+/g, " ")
      .slice(0, 200)}`;

  const active = (record) =>
    enabledGlobally && record.enabled && record.revision && record.manifest;

  function skipped() {
    if (!enabledGlobally) return [];
    const notes = [];
    for (const record of store.list()) {
      if (!active(record)) continue;
      for (const hook of record.manifest.hooks ?? []) {
        const offered = hookPoint(hook.point)?.version;
        if (offered !== undefined && offered !== hook.version)
          notes.push({
            modId: record.id,
            point: hook.point,
            wanted: hook.version,
            offered,
          });
      }
    }
    return notes;
  }

  // The mods that take part at `point`, in the owner's order: enabled, running, with a
  // hook of the current version; `applies(record)` is the session/project rule.
  function receivers(point, applies) {
    const offered = hookPoint(point)?.version;
    const found = [];
    if (offered === undefined || !enabledGlobally) return found;
    for (const record of store.list()) {
      if (!active(record)) {
        versionNotes.delete(record.id);
        continue;
      }
      const hook = (record.manifest.hooks ?? []).find((item) => item.point === point);
      if (!hook) continue;
      if (hook.version !== offered) {
        const seen = versionNotes.get(record.id) ?? new Set();
        const key = `${record.revision}\n${point}`;
        if (!seen.has(key)) {
          seen.add(key);
          versionNotes.set(record.id, seen);
          try {
            log(
              record.id,
              `hook ${point}: written for version ${hook.version}, this AgentPier offers version ${offered}`,
            );
          } catch {
            // The mod may be gone.
          }
        }
        continue;
      }
      if (supervisor.status(record.id).state !== "running") continue;
      if (applies(record)) found.push({ record, version: offered });
    }
    return found;
  }

  // The session of a delivery as the mod sees it, and the rule for who gets it;
  // `null` when mods may not see the session at all.
  async function scope({ sessionId, projectId } = {}) {
    if (!sessionId) {
      const project = projectId ?? null;
      return {
        session: null,
        applies: (record) => project === null || selectsProject(record, project),
      };
    }
    let session = null;
    try {
      session = (await services.sessions?.get(sessionId)) ?? null;
    } catch {
      session = null;
    }
    if (!isOwnerInteractiveSession(session, services)) return null;
    const project = projectId ?? modSessionProjectId(services, sessionId);
    return {
      session: { id: session.id ?? sessionId, cli: session.tool, projectId: project },
      applies: (record) => matches(record, session.tool, project),
    };
  }

  async function deliverEvent(point, payload, options) {
    const found = await scope(options);
    if (!found) return;
    for (const { record, version } of receivers(point, found.applies)) {
      const id = record.id;
      const count = inFlight.get(id) ?? 0;
      if (count >= MAX_IN_FLIGHT) {
        const key = `${id}\n${point}`;
        dropped.set(key, (dropped.get(key) ?? 0) + 1);
        report(id, point, `${dropped.get(key)} deliveries dropped, too many in flight`);
        continue;
      }
      inFlight.set(id, count + 1);
      supervisor
        .call(
          id,
          "hook.event",
          { point, version, payload, session: found.session },
          eventTimeoutMs,
        )
        .catch((error) => {
          if (error?.code !== "MOD_NOT_RUNNING") report(id, point, describe(error));
        })
        .finally(() => {
          const left = (inFlight.get(id) ?? 1) - 1;
          if (left > 0) inFlight.set(id, left);
          else inFlight.delete(id);
        });
    }
  }

  async function runFilter(point, value, options = {}) {
    const unchanged = { value, vetoedBy: null };
    const found = await scope(options);
    if (!found) return unchanged;
    const accept = options.accept ?? ((candidate) => candidate);
    const start = now();
    let current = value;
    for (const { record, version } of receivers(point, found.applies)) {
      const id = record.id;
      const remaining = filterTotalMs - (now() - start);
      if (remaining <= 0) {
        report(id, point, `skipped, the filters used up ${filterTotalMs} ms`);
        continue;
      }
      let answer;
      try {
        answer = await supervisor.call(
          id,
          "hook.filter",
          { point, version, value: current, session: found.session },
          Math.min(filterTimeoutMs, remaining),
        );
      } catch (error) {
        if (error?.code !== "MOD_NOT_RUNNING") report(id, point, describe(error));
        continue;
      }
      if (!plain(answer)) {
        report(id, point, "the answer is not an object, ignored");
        continue;
      }
      if (answer.veto === true) return { value: current, vetoedBy: id };
      if (!Object.hasOwn(answer, "value")) continue;
      let next = null;
      try {
        next = plain(answer.value) ? accept(answer.value, current) : null;
      } catch {
        next = null;
      }
      if (next === null || next === undefined)
        report(id, point, "the changed value is not accepted, ignored");
      else current = next;
    }
    return { value: current, vetoedBy: null };
  }

  return {
    /** Delivers an event in the background; returns at once and never throws. */
    emit(point, payload, options) {
      try {
        if (hookPoint(point)?.kind !== "event") return;
        deliverEvent(point, payload, options).catch(() => {});
      } catch {
        // A hook never disturbs the caller.
      }
    },

    /** `{ value, vetoedBy }`: the value after the mods' filters; never rejects. */
    async filter(point, value, options) {
      try {
        if (hookPoint(point)?.kind !== "filter") return { value, vetoedBy: null };
        return await runFilter(point, value, options);
      } catch {
        return { value, vetoedBy: null };
      }
    },

    /** Whether an enabled, running mod hooks `point` at the current version. */
    has(point) {
      try {
        return receivers(point, () => true).length > 0;
      } catch {
        return false;
      }
    },

    skipped,
    points: Object.keys(HOOK_POINTS),
  };
}
