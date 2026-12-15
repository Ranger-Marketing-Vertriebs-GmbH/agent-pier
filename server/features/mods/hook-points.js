// The places in AgentPier where a mod's server part may hook in. An "event" is
// delivered after the fact and never changes anything; a "filter" may change or veto
// the value that passes through. A hook is bound to the version of its point's payload.
export const HOOK_POINTS = Object.freeze({
  "session.turnFinished": Object.freeze({ kind: "event", version: 1 }),
  "run.finished": Object.freeze({ kind: "event", version: 1 }),
  "notification.beforeSend": Object.freeze({ kind: "filter", version: 1 }),
});

export const MAX_HOOKS = 10;

export function hookPoint(name) {
  return typeof name === "string" && Object.hasOwn(HOOK_POINTS, name)
    ? HOOK_POINTS[name]
    : null;
}

// The hooks of a manifest that are written for another version than this AgentPier
// offers: `[{ point, wanted, offered }]`. A point this build does not know is not listed.
export function outdatedHooks(manifest) {
  const notes = [];
  for (const hook of Array.isArray(manifest?.hooks) ? manifest.hooks : []) {
    const offered = hookPoint(hook?.point)?.version;
    if (offered !== undefined && offered !== hook.version)
      notes.push({ point: hook.point, wanted: hook.version, offered });
  }
  return notes;
}
