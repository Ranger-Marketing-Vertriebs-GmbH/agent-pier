// The Mods page's pure parts: a mod's permissions, state and pending request in the
// words of `copy` (modsCopy). Everything a mod names itself (name, tool names, file
// paths) was written by a session and is passed on as plain text only.

import { conflictingReplace, partVersion } from "../../lib/mods/parts.js";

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

/**
 * The events a mod reacts to in plain words: `{ key, label, detail, isNew, note }` per
 * hook of `manifest`, `detail` the sentence on what the mod is told or may do ("" for a
 * point this build has no text for, which shows its raw name). `widening` marks the
 * hooks a pending request adds; `hookNotes` (`{ point, wanted, offered }`) puts a
 * note on a hook written for another version, which receives nothing.
 */
export function hookItems(manifest, copy, widening = [], hookNotes = []) {
  const added = new Set(
    (Array.isArray(widening) ? widening : [])
      .filter((entry) => typeof entry === "string" && entry.startsWith("hook:"))
      .map((entry) => entry.slice("hook:".length)),
  );
  const notes = new Map(
    (Array.isArray(hookNotes) ? hookNotes : []).map((entry) => [entry?.point, entry]),
  );
  const hooks = Array.isArray(manifest?.hooks) ? manifest.hooks : [];
  return hooks.map((hook) => {
    const point = text(hook?.point);
    const words = copy.hooks.points[point];
    const note = notes.get(point);
    return {
      key: point,
      label: words?.label ?? point,
      detail: words?.sub ?? "",
      isNew: added.has(point),
      note: note ? copy.hooks.needsUpdate(text(note.wanted), text(note.offered)) : null,
    };
  });
}

// The supervisor's states (server/features/mods/mod-supervisor.js) and the page's own
// "pending", each as a copy key and a StatusDot tone.
const states = {
  running: ["running", "ok"],
  starting: ["starting", "working"],
  backoff: ["restarting", "warning"],
  failed: ["failed", "error"],
  stopped: ["stopped", "idle"],
  app: ["app", "ok"],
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

/**
 * The state a mod's row shows: "pending" for a mod not installed yet, else its process
 * (a mod without a server part is "app" while enabled, see mod-service.js). `webFailed`
 * (this tab recorded a failure of the mod's web part) turns "app" into "failed": for
 * a mod that is only a web part nothing else could fail.
 */
export function modState(mod, { webFailed = false } = {}) {
  if (mod?.pending && !mod.revision) return "pending";
  const state =
    typeof mod?.status === "string" ? mod.status : (mod?.status?.state ?? "stopped");
  return state === "app" && webFailed ? "failed" : state;
}

/** Whether the installed version of `mod` has no server part (so nothing to run). */
export const isWebOnly = (mod) => Boolean(mod?.revision) && mod?.hasServer === false;

/** What a pending request adds, one sentence per `widening` entry. */
export function wideningItems(pending, copy) {
  const entries = Array.isArray(pending?.widening) ? pending.widening : [];
  return entries.map((entry) => {
    const value = text(entry);
    if (value === "new") return copy.widening.new;
    if (value === "web:new") return copy.widening.webNew;
    if (value.startsWith("permission:")) {
      const name = value.slice("permission:".length);
      return copy.widening.permission(copy.permissions[name] ?? name);
    }
    if (value.startsWith("tool:")) return copy.widening.tool(value.slice("tool:".length));
    if (value.startsWith("hook:")) {
      const point = value.slice("hook:".length);
      return copy.widening.hook(copy.hooks.points[point]?.label ?? point);
    }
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
 * its pending request's (`manifest` is null until a revision is active).
 */
export const shownManifest = (mod) =>
  (mod?.revision ? mod.manifest : mod?.pending?.manifest) ?? {};

/** The name a mod shows: its shown manifest's name, else its id. */
export const modName = (mod) => text(shownManifest(mod).name || mod?.id);

const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const two = (n) => String(n).padStart(2, "0");

/**
 * A mod log line of GET /api/mods/:id/logs (`{ time, source, text }`) as the page shows
 * it: `time` in local time (`YYYY-MM-DD HH:MM:SS`, "" when the line has none),
 * `agentpier` true only when the server marked the line as AgentPier's, and the text
 * exactly as written. Anything else (an older answer's plain string) is a mod line.
 */
export function logLine(line) {
  const entry = line && typeof line === "object" ? line : { text: line };
  const at =
    typeof entry.time === "string" && ISO.test(entry.time) && new Date(entry.time);
  const time =
    at && !Number.isNaN(at.getTime())
      ? `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
      : "";
  return { time, agentpier: entry.source === "agentpier", text: text(entry.text) };
}

// What a mod's web part registered, in the order the detail lists it: the registry kind
// and its label key in `copy.detail.app.kinds`.
const registeredKinds = [
  ["route", "route"],
  ["menu", "menu"],
  ["search", "search"],
  ["command", "command"],
  ["area", "area"],
  ["token", "token"],
  ["icon", "icon"],
  ["message", "message"],
];

// A token item sets several values, a text item several keys: those count one by one.
function registeredCount(kind, list) {
  if (kind === "token")
    return list.reduce((sum, one) => sum + Object.keys(one?.values ?? {}).length, 0);
  if (kind === "message") {
    const keys = new Set();
    for (const one of list)
      for (const language of ["de", "en"])
        for (const key of Object.keys(one?.[language] ?? {})) keys.add(key);
    return keys.size;
  }
  return list.length;
}

/**
 * The "In the app" section of a mod with a web part, from this tab's own state:
 * `enabled` (the mod's switch), `off` (mods off in this tab), `enabledGlobally` (the
 * server switch), `loaded` (the loader finished this mod's activation), `failures`
 * (`{ where, message }` recorded for the mod), `items` (the mod's registry items per
 * kind) and `allParts` (`registry.list("part")` of all mods, for conflicts).
 * `state` is "failed", "off" (mods off in this tab), "disabled" (the mod or all mods
 * are off on the server), "loading" (not loaded yet) or "loaded"; `text` is its
 * sentence; `registered` lists `{ key, label, count }` of what it added; `parts` lists
 * `{ key, label, note }` per part override.
 */
export function webPartView(
  {
    enabled = true,
    off = false,
    enabledGlobally = true,
    loaded = false,
    failures = [],
    items = {},
    allParts = [],
  },
  copy,
) {
  const words = copy.detail.app;
  let state = loaded ? "loaded" : "loading";
  if (off) state = "off";
  else if (!enabled || enabledGlobally === false) state = "disabled";
  else if (failures.length) state = "failed";
  const registered =
    state === "loaded" || state === "failed"
      ? registeredKinds
          .map(([kind, key]) => ({
            key,
            label: words.kinds[key],
            count: registeredCount(kind, Array.isArray(items[kind]) ? items[kind] : []),
          }))
          .filter((entry) => entry.count > 0)
      : [];
  return {
    state,
    text: state === "loading" ? copy.loading : words[state],
    failures:
      state === "failed"
        ? failures.map(({ where, message }) => ({
            where: text(where),
            message: text(message),
          }))
        : [],
    registered,
    parts:
      state === "loaded" || state === "failed"
        ? partRows(items.part, allParts, words)
        : [],
  };
}

// One row per override of the mod: what it does and, when it does not show, why.
function partRows(own, all, words) {
  if (!Array.isArray(own)) return [];
  return own.map((one, index) => {
    const name = words.partNames[one.part] ?? one.part;
    let note = null;
    if (one.version !== partVersion(one.part))
      note = words.partVersion(one.version, partVersion(one.part));
    else {
      const other = conflictingReplace(all, one);
      if (other)
        note =
          other.modId === one.modId
            ? words.partConflictOwn
            : words.partConflict(other.modName || other.modId);
    }
    return {
      key: `${one.part}:${one.mode}:${index}`,
      label: words.partMode[one.mode === "wrap" ? "wrap" : "replace"](name),
      note,
    };
  });
}

// The permissions and events that can cost money or change what reaches the owner:
// listed first and toned as a warning wherever a mod's rights are shown.
const sensitivePermissions = new Set(["sessions.start", "sessions.send"]);
const sensitiveHooks = new Set(["notification.beforeSend"]);

/**
 * What a mod may do, its permissions and the events it reacts to in one list:
 * `{ key, kind, label, detail, note, isNew, sensitive }`, the sensitive entries first
 * (each kind in manifest order otherwise). `detail` of a permission is its technical
 * name, of an event the sentence on what the mod is told; `note` is an event's
 * needs-an-update note or null.
 */
export function capabilityItems(manifest, copy, widening = [], hookNotes = []) {
  const items = [
    ...permissionItems(manifest, copy, widening).map((item) => ({
      ...item,
      key: `permission:${item.key}`,
      kind: "permission",
      note: null,
      sensitive: sensitivePermissions.has(item.detail),
    })),
    ...hookItems(manifest, copy, widening, hookNotes).map((item) => ({
      ...item,
      key: `hook:${item.key}`,
      kind: "hook",
      sensitive: sensitiveHooks.has(item.key),
    })),
  ];
  return [
    ...items.filter((item) => item.sensitive),
    ...items.filter((i) => !i.sensitive),
  ];
}

/** Whether `mod` is a request for a mod that is not installed yet. */
export const isNewRequest = (mod) => Boolean(mod?.pending) && !mod?.revision;

/**
 * The Mods list in its groups, in this order and without empty ones: "waiting" (a
 * pending request, new mod or change), "active" (enabled) and "off". A failed mod
 * stays in the group its switch puts it in; its row shows the failure.
 */
export function modGroups(mods) {
  const list = Array.isArray(mods) ? mods : [];
  const waiting = list.filter((mod) => mod?.pending);
  const active = list.filter((mod) => !mod?.pending && mod?.enabled);
  const off = list.filter((mod) => !mod?.pending && !mod?.enabled);
  return [
    { id: "waiting", items: waiting },
    { id: "active", items: active },
    { id: "off", items: off },
  ].filter((group) => group.items.length);
}

/** The mod a desktop shows when none is chosen: the first waiting one, else the first. */
export const firstShownMod = (mods) => modGroups(mods)[0]?.items[0] ?? null;
