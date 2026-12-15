import { isOwnerInteractiveSession } from "./owner-sessions.js";
import { hookPoint, outdatedHooks } from "./hook-points.js";
import { matches, selectsProject } from "./mod-applicability.js";
import { modSessionProjectId } from "./mod-host-api.js";

const FILTER_TIMEOUT_MS = 1000;
const FILTER_TOTAL_MS = 3000;
const EVENT_TIMEOUT_MS = 10_000;
const MAX_IN_FLIGHT = 8;
const LOG_INTERVAL_MS = 60_000;
const PAUSE_MS = 60_000;

const TIMED_OUT = Symbol("timed out");

// The promise's value, or a rejection with TIMED_OUT when it does not answer in time.
function within(promise, ms) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(TIMED_OUT), ms);
  });
  return Promise.race([Promise.resolve(promise), limit]).finally(() =>
    clearTimeout(timer),
  );
}

const plain = (value) =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

/**
 * Delivers AgentPier's hook points to mod processes (docs/mods.md): `emit` for events,
 * `filter` for values a mod may change or veto. `filter(point, value, { sessionId,
 * projectId, accept, label })`: `accept(candidate, current)` returns the next value or
 * null to ignore an answer, and `label` names what a veto suppressed, for the log line. Core code reaches it as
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
  const paused = new Map(); // mod id\npoint -> { until, revision } of a filter that did not answer
  const versionNotes = new Map(); // mod id -> keys already logged for this activation
  let hostLogAt = -Infinity;
  // The store's records, read from disk once and kept until the store changes
  // (`invalidate`): hot paths ask many times a minute.
  let records = null;
  const list = () => {
    if (!records) records = store.list();
    return records;
  };
  let chain = Promise.resolve(); // event deliveries start in the order `emit` was called

  // At most one line per mod and slot per minute, counting what it held back. `slot`
  // is the point unless a kind of line needs a limit of its own. `message` may be a
  // function, called only when the line is written. `counted: false` leaves out the
  // "more not logged" suffix (a line that carries its own count). Returns whether a line
  // was written.
  function report(modId, point, message, slot = point, counted = true) {
    const key = `${modId}\n${slot}`;
    const entry = lastLog.get(key);
    const time = now();
    if (entry && time - entry.at < LOG_INTERVAL_MS) {
      entry.suppressed += 1;
      return false;
    }
    const more =
      counted && entry?.suppressed
        ? ` (${entry.suppressed} more in the last minute not logged)`
        : "";
    lastLog.set(key, { at: time, suppressed: 0 });
    const text = typeof message === "function" ? message() : message;
    try {
      log(modId, `hook ${point}: ${text}${more}`);
    } catch {
      // The mod may be gone.
    }
    return true;
  }

  // A problem with no mod to log it against (a session lookup that does not answer, a
  // payload that cannot be copied) goes to the server's own log, once a minute.
  function reportHost(message) {
    const time = now();
    if (time - hostLogAt < LOG_INTERVAL_MS) return;
    hostLogAt = time;
    console.error(`AgentPier hooks: ${message}`);
  }

  // Forgets what was kept for mods that are gone or no longer active, so the maps
  // cannot grow over time. (The in-flight counters empty themselves when a delivery
  // ends, at the latest after the event timeout.)
  function prune() {
    const live = new Set();
    for (const record of list()) if (active(record)) live.add(record.id);
    for (const map of [dropped, lastLog, paused])
      for (const key of map.keys()) if (!live.has(key.split("\n")[0])) map.delete(key);
    for (const id of versionNotes.keys()) if (!live.has(id)) versionNotes.delete(id);
  }

  // AgentPier stopped the mod (disable, update, rollback, shutdown) or it is not running:
  // not the mod's failure. A crash is logged by the supervisor.
  const stopped = (error) =>
    error?.code === "MOD_NOT_RUNNING" || error?.code === "MOD_STOPPED";

  const describe = (error) =>
    `${typeof error?.code === "string" ? `${error.code}: ` : ""}${String(
      error?.message ?? error,
    )
      .replace(/\s+/g, " ")
      .slice(0, 200)}`;

  const active = (record) =>
    enabledGlobally && record.enabled && record.revision && record.manifest;

  // The hooks of one record that are written for another version than offered (one
  // rule, hook-points.js), whether or not the mod is enabled.
  function skippedFor(record) {
    if (!enabledGlobally || !record?.revision) return [];
    return outdatedHooks(record.manifest).map((note) => ({ modId: record.id, ...note }));
  }

  const skipped = () => list().flatMap(skippedFor);

  // The mods that take part at `point`, in the owner's order: enabled, running, with a
  // hook of the current version; `applies(record)` is the session/project rule. Writes
  // nothing; `mismatched` lists the mods whose hook is written for another version.
  function find(point, applies) {
    const offered = hookPoint(point)?.version;
    const found = [];
    const mismatched = [];
    if (offered === undefined || !enabledGlobally) return { found, mismatched };
    for (const record of list()) {
      if (!active(record)) continue;
      const hook = (record.manifest.hooks ?? []).find((item) => item.point === point);
      if (!hook) continue;
      if (hook.version !== offered) {
        mismatched.push({ record, wanted: hook.version, offered });
        continue;
      }
      if (supervisor.status(record.id).state !== "running") continue;
      if (applies(record)) found.push({ record, version: offered });
    }
    return { found, mismatched };
  }

  // `find` for a delivery: also records each version mismatch once per revision.
  function receivers(point, applies) {
    prune();
    const { found, mismatched } = find(point, applies);
    for (const { record, wanted, offered } of mismatched) {
      const seen = versionNotes.get(record.id) ?? new Set();
      const key = `${record.revision}\n${point}`;
      if (seen.has(key)) continue;
      seen.add(key);
      versionNotes.set(record.id, seen);
      try {
        log(
          record.id,
          `hook ${point}: written for version ${wanted}, this AgentPier offers version ${offered}`,
        );
      } catch {
        // The mod may be gone.
      }
    }
    return found;
  }

  // The session of a delivery as the mod sees it, and the rule for who gets it;
  // `null` when mods may not see the session at all.
  // `budgetMs` bounds the session lookup; a lookup that does not answer in time counts
  // as a session mods may not see.
  async function scope({ sessionId, projectId } = {}, budgetMs = eventTimeoutMs) {
    if (!sessionId) {
      const project = projectId ?? null;
      // A notice with neither a session nor a project goes only to the mods that
      // apply to every project, as a session without a project does.
      return { session: null, applies: (record) => selectsProject(record, project) };
    }
    let session = null;
    try {
      session = (await within(services.sessions?.get(sessionId), budgetMs)) ?? null;
    } catch (error) {
      if (error === TIMED_OUT)
        reportHost(`no answer for the session lookup within ${budgetMs} ms`);
      session = null;
    }
    if (!isOwnerInteractiveSession(session, services)) return null;
    // A project the caller names takes precedence over the session's own project.
    const project = projectId ?? modSessionProjectId(services, sessionId);
    return {
      session: { id: session.id ?? sessionId, cli: session.tool, projectId: project },
      applies: (record) => matches(record, session.tool, project),
    };
  }

  async function deliverEvent(point, payload, lookup) {
    const found = await lookup;
    if (!found) return;
    for (const { record, version } of receivers(point, found.applies)) {
      const id = record.id;
      const count = inFlight.get(id) ?? 0;
      if (count >= MAX_IN_FLIGHT) {
        const key = `${id}\n${point}`;
        dropped.set(key, (dropped.get(key) ?? 0) + 1);
        // Its own slot: a drop line must not hide a failure line, and the count is
        // what was dropped since the last drop line.
        const written = report(
          id,
          point,
          () => {
            const count = dropped.get(key);
            return `${count} deliver${count === 1 ? "y" : "ies"} dropped, too many in flight`;
          },
          `${point}\ndropped`,
          false,
        );
        if (written) dropped.delete(key);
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
          if (!stopped(error)) report(id, point, describe(error));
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
    const start = now();
    // The budget starts here: a session lookup counts against it.
    const found = await scope(options, filterTotalMs);
    if (!found) return unchanged;
    const accept = options.accept ?? ((candidate) => candidate);
    // What a veto suppressed, as the caller names it, for the log line.
    const label =
      typeof options.label === "string" && options.label.trim()
        ? options.label.replace(/\s+/g, " ").trim().slice(0, 80)
        : "value";
    let current = value;
    for (const { record, version } of receivers(point, found.applies)) {
      const id = record.id;
      const pause = `${id}\n${point}`;
      // A mod whose filter did not answer in time is not asked again for a minute,
      // unless it was updated or rolled back since.
      const held = paused.get(pause);
      if (held) {
        if (held.revision === record.revision && now() < held.until) continue;
        paused.delete(pause);
      }
      const remaining = filterTotalMs - (now() - start);
      if (remaining <= 0) {
        report(id, point, `skipped, the filters used up ${filterTotalMs} ms`);
        continue;
      }
      // What is left of the total may be less than the mod's own time.
      const timeout = Math.min(filterTimeoutMs, remaining);
      let answer;
      try {
        answer = await supervisor.call(
          id,
          "hook.filter",
          { point, version, value: current, session: found.session },
          timeout,
        );
      } catch (error) {
        if (error?.code === "MOD_TIMEOUT" && timeout >= filterTimeoutMs) {
          // Its own full time ran out: the mod is slow.
          paused.set(pause, { until: now() + PAUSE_MS, revision: record.revision });
          report(id, point, "no answer in time, paused for 60 s");
        } else if (error?.code === "MOD_TIMEOUT") {
          // Only the rest of the total ran out: not the mod's fault, no pause.
          report(id, point, `skipped, the filters used up ${filterTotalMs} ms`);
        } else if (!stopped(error)) report(id, point, describe(error));
        continue;
      }
      if (!plain(answer)) {
        report(id, point, "the answer is not an object, ignored");
        continue;
      }
      if (answer.veto === true) {
        report(id, point, `suppressed a ${label}`, `${point}\nveto`);
        return { value: current, vetoedBy: id };
      }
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
        let copy;
        try {
          copy = structuredClone(payload);
        } catch {
          reportHost(`a ${point} payload cannot be copied, dropped`);
          return;
        }
        // The lookup starts now; deliveries start in the order of the calls.
        const lookup = scope(options).catch(() => null);
        chain = chain.then(() => deliverEvent(point, copy, lookup)).catch(() => {});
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
        return find(point, () => true).found.length > 0;
      } catch {
        return false;
      }
    },

    /** The store changed: read its records again. */
    invalidate() {
      records = null;
    },

    skipped,
    skippedFor,
  };
}
