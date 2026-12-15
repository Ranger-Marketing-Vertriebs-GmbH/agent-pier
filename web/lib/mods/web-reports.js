// Tells the server what happened to the mods' web parts in this tab, so each mod's log
// (mod_logs) shows it: every recorded failure once, and a successful load once per
// revision. At most 20 reports per mod and minute leave the tab; a report that fails is
// dropped, never retried and never recorded as a failure itself.
const LIMIT = 20;
const WINDOW_MS = 60_000;
const MAX_MESSAGE = 2000;
const MAX_WHERE = 200;

/** The revision in a web entry URL (`/api/mods/<id>/web/<revision>/…`), else null. */
export function revisionOf(entry) {
  const match = /^\/api\/mods\/[^/]+\/web\/([^/]+)\//.exec(
    typeof entry === "string" ? entry : "",
  );
  return match ? match[1] : null;
}

/** A reporter over `send(modId, body)`; `now()` gives the time in ms. */
export function createWebReporter({ send, now = Date.now }) {
  let reported = new Set();
  const loaded = new Set();
  const recent = new Map();

  const allowed = (modId) => {
    const time = now();
    const times = (recent.get(modId) ?? []).filter((at) => time - at < WINDOW_MS);
    recent.set(modId, times);
    if (times.length >= LIMIT) return false;
    times.push(time);
    return true;
  };
  const post = (modId, body) => {
    if (!allowed(modId)) return;
    try {
      Promise.resolve(send(modId, body)).catch(() => {});
    } catch {
      // A report that cannot be sent is dropped.
    }
  };

  return {
    /** Reports the failures (`{ modId, where, message, at }`) not reported yet. */
    failures(list, revisions) {
      const current = new Set();
      for (const failure of list) {
        const revision = revisions.get(failure.modId);
        if (!revision) continue;
        const where = String(failure.where).slice(0, MAX_WHERE);
        const message = String(failure.message).slice(0, MAX_MESSAGE);
        const key = [failure.modId, revision, where, message, failure.at].join("\n");
        current.add(key);
        if (reported.has(key)) continue;
        post(failure.modId, { revision, where, message });
      }
      // Only the failures still recorded are remembered, so the set stays small.
      reported = current;
    },
    /** Reports a successful load of `revision`, once per revision. */
    loaded(modId, revision) {
      const key = `${modId}\n${revision}`;
      if (!revision || loaded.has(key)) return;
      loaded.add(key);
      post(modId, { revision, loaded: true });
    },
  };
}
