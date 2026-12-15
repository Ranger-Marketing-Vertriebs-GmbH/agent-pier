import { serverMessages } from "../../lib/i18n/de.js";

// What the owner's browser reports about a mod's web part: each recorded failure once
// (`{ revision, where, message }`) and a successful load (`{ revision, loaded: true }`).
// Each becomes an AgentPier line in the mod's log, so the session that wrote the mod
// sees it in mod_logs. A load line is written once per revision for the life of the
// server process, not per page load. Only for the active revision of a mod with a web
// part; at most 20 failure lines and 5 load lines per mod and minute.
const LIMIT = 20;
// Loads count apart, so a burst of failures never hides that a tab loaded the part.
const LOAD_LIMIT = 5;
const WINDOW_MS = 60_000;
const MAX_MESSAGE = 2000;
const MAX_WHERE = 200;

const invalid = () =>
  Object.assign(new Error(serverMessages.mods.updateInvalid), {
    status: 400,
    code: "MOD_UPDATE_INVALID",
  });
const oneLine = (text, max) => text.replace(/\s+/g, " ").trim().slice(0, max);

export function createWebReports({ store, log, now = Date.now }) {
  // `<kind>\n<mod id>` -> times of the lines written in the window, failures and loads apart.
  const recent = new Map();
  // mod id -> the revision whose load line is written; replaced by the next revision.
  const loadedRevision = new Map();

  return {
    /** Writes the report to the mod's log: `{ logged }`, false when not taken. */
    report(id, body) {
      const { revision, where, message, loaded } = body ?? {};
      if (typeof revision !== "string" || !revision) throw invalid();
      const failure = typeof where === "string" && typeof message === "string";
      if (!failure && loaded !== true) throw invalid();
      let record;
      try {
        record = store.get(id);
      } catch {
        loadedRevision.delete(id);
        return { logged: false };
      }
      if (record.revision !== revision || !record.manifest?.web) return { logged: false };
      if (!failure && loadedRevision.get(id) === revision) return { logged: false };
      const time = now();
      const bucket = `${failure ? "failure" : "load"}\n${id}`;
      const times = (recent.get(bucket) ?? []).filter((at) => time - at < WINDOW_MS);
      if (times.length >= (failure ? LIMIT : LOAD_LIMIT)) {
        recent.set(bucket, times);
        return { logged: false };
      }
      times.push(time);
      recent.set(bucket, times);
      if (!failure) loadedRevision.set(id, revision);
      log(
        id,
        failure
          ? `web: ${oneLine(where, MAX_WHERE)}: ${oneLine(message, MAX_MESSAGE)}`
          : "web: loaded in the app",
      );
      return { logged: true };
    },
  };
}
