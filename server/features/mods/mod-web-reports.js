import { serverMessages } from "../../lib/i18n/de.js";

// What the owner's browser reports about a mod's web part: each recorded failure once
// (`{ revision, where, message }`) and a successful load once per revision and tab
// (`{ revision, loaded: true }`). Each becomes an AgentPier line in the mod's log, so
// the session that wrote the mod sees it in mod_logs. Only for the active revision of
// a mod with a web part; at most 20 lines per mod and minute.
const LIMIT = 20;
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
  const recent = new Map(); // mod id -> times of the lines written in the window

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
        return { logged: false };
      }
      if (record.revision !== revision || !record.manifest?.web) return { logged: false };
      const time = now();
      const times = (recent.get(id) ?? []).filter((at) => time - at < WINDOW_MS);
      if (times.length >= LIMIT) {
        recent.set(id, times);
        return { logged: false };
      }
      times.push(time);
      recent.set(id, times);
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
