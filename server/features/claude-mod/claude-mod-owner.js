import fs from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { validSession } from "../requests/request-validation.js";

const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.length === b.length &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * The Claude Code launch a bridge mod request belongs to, checked like a native
 * channel's hello and the pushes after it; remembered for a second, as the mod
 * reports about ten times a second. `file(id)` is the launch file of session `id`,
 * `sessions` the session store. `owner(id, token)` resolves the launch, null (not
 * this launch: 401) or `{ status: 410 }` (the session no longer runs there).
 *
 * `sessions.get` waits for the session's input lock. What holds it may itself wait for
 * the mod's next report (a stop of the answer, a delivery), so a launch that was
 * verified before is checked against its stored record (`sessions.metadata`) instead.
 */
export function createModOwner({ file, sessions }) {
  const cache = new Map();
  const runs = (session, launch) =>
    session?.status === "running" &&
    session.accountId === launch.accountId &&
    session.tool === launch.tool;
  return {
    async owner(id, token) {
      if (!validSession(id)) return null;
      const cached = cache.get(id);
      if (cached && Date.now() - cached.at < 1000 && equal(token, cached.owner.token))
        return cached.owner;
      let launch;
      try {
        launch = JSON.parse(await fs.readFile(file(id), "utf8"));
      } catch {
        return null;
      }
      if (launch.tool !== "claude" || !equal(token, launch.token)) return null;
      const known =
        equal(token, cached?.owner.token) &&
        runs(await sessions.metadata?.(id).catch(() => null), launch);
      if (!known && !runs(await sessions.get(id).catch(() => null), launch))
        return { status: 410 };
      if (cache.size > 256) cache.clear();
      cache.set(id, { owner: launch, at: Date.now() });
      return launch;
    },
    forget(id) {
      cache.delete(id);
    },
    clear() {
      cache.clear();
    },
  };
}
