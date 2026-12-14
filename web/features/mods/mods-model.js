// The Mods page's pure parts: a mod's permissions, state and pending request in the
// words of `copy` (modsCopy). Everything a mod names itself (name, tool names, file
// paths) was written by a session and is passed on as plain text only.

const text = (value) => (typeof value === "string" ? value : String(value ?? ""));

/**
 * The permissions of `manifest` in plain words: `{ key, label, detail, isNew }` per
 * permission, `detail` its technical name. `widening` (a pending request's) marks the
 * ones the request adds.
 */
export function permissionItems(manifest, copy, widening = []) {
  const added = new Set(
    (Array.isArray(widening) ? widening : [])
      .filter((entry) => typeof entry === "string" && entry.startsWith("permission:"))
      .map((entry) => entry.slice("permission:".length)),
  );
  const names = Array.isArray(manifest?.permissions) ? manifest.permissions : [];
  return names.map((name) => ({
    key: text(name),
    label: copy.permissions[name] ?? text(name),
    detail: text(name),
    isNew: added.has(name),
  }));
}

// The supervisor's states (server/features/mods/mod-supervisor.js) and the page's own
// "pending", each as a copy key and a StatusDot tone.
const states = {
  running: ["running", "ok"],
  starting: ["starting", "working"],
  backoff: ["restarting", "warning"],
  failed: ["failed", "error"],
  stopped: ["stopped", "idle"],
  pending: ["pending", "waiting"],
};

/**
 * `{ text, tone }` of a mod's state: a supervisor state string, a supervisor status
 * `{ state }`, or "pending" (modState). Anything unknown reads as stopped.
 */
export function statusLabel(status, copy) {
  const state = typeof status === "string" ? status : status?.state;
  const [key, tone] = states[state] ?? states.stopped;
  return { text: copy.status[key], tone };
}

/** The state a mod's row shows: "pending" for a mod not installed yet, else its process. */
export function modState(mod) {
  if (mod?.pending && !mod.revision) return "pending";
  return typeof mod?.status === "string" ? mod.status : (mod?.status?.state ?? "stopped");
}

/** What a pending request adds, one sentence per `widening` entry. */
export function wideningItems(pending, copy) {
  const entries = Array.isArray(pending?.widening) ? pending.widening : [];
  return entries.map((entry) => {
    const value = text(entry);
    if (value === "new") return copy.widening.new;
    if (value.startsWith("permission:")) {
      const name = value.slice("permission:".length);
      return copy.widening.permission(copy.permissions[name] ?? name);
    }
    if (value.startsWith("tool:")) return copy.widening.tool(value.slice("tool:".length));
    return value;
  });
}

/** The changed files of a pending request: `{ kind, path }`, `kind` in words or "". */
export function changedFileItems(pending, copy) {
  const entries = Array.isArray(pending?.changedFiles) ? pending.changedFiles : [];
  return entries.map((entry) => {
    const value = text(entry);
    const match = /^(added|changed|removed): (.*)$/s.exec(value);
    return match
      ? { kind: copy.files[match[1]], path: match[2] }
      : { kind: "", path: value };
  });
}

/**
 * The manifest a mod is shown by: the installed one, or for a mod not installed yet
 * its pending request's (the store keeps the first request's as `manifest`).
 */
export const shownManifest = (mod) =>
  (mod?.revision ? mod.manifest : (mod?.pending?.manifest ?? mod?.manifest)) ?? {};

/** The name a mod shows: its shown manifest's name, else its id. */
export const modName = (mod) => text(shownManifest(mod).name || mod?.id);
