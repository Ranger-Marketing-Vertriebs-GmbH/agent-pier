// The live `state` topic: the owner's workspace state (workspace-state.js) as rows,
// the same value GET /api/state answers. It is read again after every
// OperationsEvents collect (2.5 s, reusing the session list it read) and on writes
// of accounts, provider connections, preferences and the installer; the hub pushes a
// frame only when the value changed, as a delta of the rows that changed. A session's
// native activity reads only that session's activity again (patchSessions), and an
// inbox change only the inbox count: one row each, without listing every session. The topic has no hub sampler: the collect reads every 2.5 s, and
// each read detects the slow parts (CLIs, PATH utilities) again once
// workspace-state.js's 60 s cache has expired.
import { withoutReadStamp, workspaceStateOf } from "./workspace-state.js";

// A state of many sessions (about 1-3 KiB each) passes 128 KiB; like `agent.list`, a
// snapshot may reach 1 MiB, and its later changes travel as small deltas. A larger
// one goes `stale` (at most once per 10 s per tab, live-instance.js) and the tab reads
// GET /api/state instead.
export const STATE_MAX_BYTES = 1048576;

/** The topic definition for LiveHub#define. */
export function stateTopic(services) {
  const state = workspaceStateOf(services);
  return {
    name: "state",
    mode: "rows",
    maxBytes: STATE_MAX_BYTES,
    authorize: (principal) => principal?.role === "owner",
    scopeKey: () => "owner",
    read: (_principal, _param, context) => state.read({ basedOn: context?.basedOn }),
    patch: (value, keys) => patchState(services, value, keys),
    // The read stamp (readStartedAt) changes on every read; only the state counts.
    digest: withoutReadStamp,
    watch({ invalidate, patch }) {
      const stops = [
        // The collect has just listed the sessions: the read reuses that list.
        services.operationsEvents?.onSessions((sessions, listedAt) => {
          state.offerSessions(sessions, listedAt);
          invalidate();
        }),
        services.chatEvents?.subscribeAll((event) => {
          if (event?.type !== "native-activity") return;
          // The report changed the reading: the next one looks again.
          services.activity?.invalidate?.(event.sessionId);
          patch(sessionKey(event.sessionId));
        }),
        services.inbox?.subscribe(() => patch(INBOX_KEY)),
      ];
      return () => {
        for (const stop of stops) stop?.();
      };
    },
  };
}

const INBOX_KEY = "inbox";
const sessionKey = (id) => `session:${id}`;

/**
 * The state with only `keys` read again: each `session:<id>` its activity (the
 * session's stored record with the status of the last list), `inbox` the inbox
 * count. Undefined, so the whole state is read, when a session is not in the state
 * or its stored status differs from the listed one.
 */
export async function patchState(services, value, keys) {
  if (!Array.isArray(value?.sessions)) return undefined;
  const next = { ...value, sessions: [...value.sessions] };
  const ids = keys.filter((key) => key !== INBOX_KEY);
  if (ids.some((key) => !String(key).startsWith("session:"))) return undefined;
  const rows = ids.map((key) => {
    const id = String(key).slice("session:".length);
    return { id, index: next.sessions.findIndex((session) => session.id === id) };
  });
  if (rows.some(({ index }) => index < 0)) return undefined;
  const records = await Promise.all(
    rows.map(({ id }) => services.sessions.metadata(id).catch(() => null)),
  );
  if (records.some((record, i) => record?.status !== next.sessions[rows[i].index].status))
    return undefined;
  // Started in one turn, so their screens are captured by one tmux process. A stopped
  // session's activity says stopped, whatever it reported.
  const read = await Promise.all(
    rows.map(async ({ index }, i) => {
      const row = next.sessions[index];
      if (row.status !== "running") return row;
      return { ...row, activity: await services.activity.read(records[i]) };
    }),
  );
  rows.forEach(({ index }, position) => (next.sessions[index] = read[position]));
  if (keys.includes(INBOX_KEY))
    next.inbox = (await services.inbox?.summary?.().catch(() => null)) ?? null;
  return next;
}

/** Calls `listener` after each call of `object[method]` (after it settles, if async). */
export function after(object, method, listener) {
  const original = object?.[method];
  if (typeof original !== "function") return;
  object[method] = function (...args) {
    const result = original.apply(this, args);
    if (typeof result?.then === "function") result.then(listener, listener);
    else listener();
    return result;
  };
}

/**
 * Signals the `state` topic on the writes it does not see through an event:
 * accounts and provider connections (both write through save()), preferences, and
 * installer jobs (their end changes the detected CLIs, so the slow parts too).
 */
export function watchStateWrites(services, hub) {
  const changed = () => hub.invalidate("state");
  const installed = () => {
    workspaceStateOf(services).invalidateSlow();
    changed();
  };
  after(services.accounts, "save", changed);
  after(services.providerConnections, "save", changed);
  after(services.preferences, "update", changed);
  after(services.installer, "remove", installed);
  const { installer } = services;
  if (typeof installer?.schedule === "function") {
    const schedule = installer.schedule;
    installer.schedule = function (...args) {
      const result = schedule.apply(this, args);
      Promise.resolve(this.active?.done).then(installed, installed);
      return result;
    };
  }
}
