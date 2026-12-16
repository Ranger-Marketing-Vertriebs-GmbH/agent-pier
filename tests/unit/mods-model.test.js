// The Mods page's pure parts (web/features/mods/mods-model.js): permissions in plain
// words in both languages, the state of a mod and a pending request in words.
import test from "node:test";
import assert from "node:assert/strict";
import { modsCopy as de } from "../../web/lib/i18n/de/mods.js";
import { modsCopy as en } from "../../web/lib/i18n/en/mods.js";
import {
  capabilityItems,
  changedFileItems,
  firstShownMod,
  hookItems,
  isNewRequest,
  isWebOnly,
  modGroups,
  logLine,
  modName,
  modState,
  permissionItems,
  statusLabel,
  webPartView,
  wideningItems,
} from "../../web/features/mods/mods-model.js";
import { MOD_PERMISSIONS } from "../../server/features/mods/mod-manifest.js";

test("permissionItems returns one entry per permission in plain words, de and en", () => {
  const manifest = { permissions: [...MOD_PERMISSIONS] };
  for (const copy of [de, en]) {
    const items = permissionItems(manifest, copy);
    assert.equal(items.length, MOD_PERMISSIONS.length);
    for (const [index, name] of MOD_PERMISSIONS.entries()) {
      assert.equal(items[index].detail, name);
      assert.equal(typeof items[index].label, "string");
      assert.ok(items[index].label.length > 0, name);
      assert.notEqual(items[index].label, name);
    }
  }
  assert.equal(
    permissionItems({ permissions: ["notify"] }, en)[0].label,
    "Send you notifications",
  );
  assert.equal(
    permissionItems({ permissions: ["sessions.start"] }, de)[0].label,
    "Sessions fortsetzen oder neu starten und bestimmen, wie frei sie handeln",
  );
  assert.equal(
    permissionItems({ permissions: ["routes"] }, en)[0].label,
    "Answer requests from its own pages in AgentPier",
  );
  assert.equal(
    permissionItems({ permissions: ["live"] }, en)[0].label,
    "Push live updates to its own pages",
  );
  // The new ones of a pending request are marked.
  const marked = permissionItems({ permissions: ["notify", "storage"] }, en, [
    "permission:storage",
    "tool:echo",
  ]);
  assert.deepEqual(
    marked.map((item) => item.isNew),
    [false, true],
  );
  assert.deepEqual(permissionItems({}, en), []);
  assert.deepEqual(permissionItems(null, en), []);
});

test("statusLabel names each supervisor state, waiting and unknown states", () => {
  assert.equal(statusLabel("running", en).text, "Running");
  assert.equal(statusLabel("running", en).tone, "ok");
  assert.equal(statusLabel({ state: "failed" }, en).text, "Failed");
  assert.equal(statusLabel("failed", en).tone, "error");
  assert.equal(statusLabel("backoff", en).text, "Restarting");
  assert.equal(statusLabel("starting", en).text, "Starting");
  assert.equal(statusLabel("stopped", en).text, "Stopped");
  assert.equal(statusLabel("pending", en).text, "Waiting for approval");
  assert.equal(statusLabel("pending", de).text, "Wartet auf Bestätigung");
  assert.equal(statusLabel("whatever", en).text, "Stopped");
});

test("modState prefers waiting for approval for a mod that is not installed yet", () => {
  const pending = { revision: "0123456789abcdef", widening: ["new"], changedFiles: [] };
  assert.equal(modState({ revision: null, pending, status: "stopped" }), "pending");
  assert.equal(modState({ revision: "a", pending, status: "running" }), "running");
  assert.equal(modState({ revision: "a", pending: null, status: "failed" }), "failed");
});

test("a mod without a server part is in the app, and a failed web part is failed", () => {
  assert.deepEqual(statusLabel("app", en), { text: "Active in the app", tone: "ok" });
  assert.equal(statusLabel("app", de).text, "In der App aktiv");
  const webOnly = { revision: "a", pending: null, status: "app", hasServer: false };
  assert.equal(modState(webOnly), "app");
  assert.equal(modState(webOnly, { webFailed: true }), "failed");
  // Disabled, it is the normal off state; a running process is never replaced.
  assert.equal(
    modState({ ...webOnly, status: "stopped" }, { webFailed: true }),
    "stopped",
  );
  assert.equal(
    modState({ revision: "a", status: "running" }, { webFailed: true }),
    "running",
  );
  assert.equal(isWebOnly(webOnly), true);
  assert.equal(isWebOnly({ ...webOnly, hasServer: true }), false);
  // A request not approved yet says nothing about a server; an older answer neither.
  assert.equal(isWebOnly({ revision: null, hasServer: false }), false);
  assert.equal(isWebOnly({ revision: "a" }), false);
});

test("wideningItems and changedFileItems put a pending request in words", () => {
  const pending = {
    widening: ["new", "permission:sessions.start", "tool:echo_back"],
    changedFiles: ["added: server.js", "changed: lib/a.js", "removed: old.js", "odd"],
  };
  assert.deepEqual(wideningItems(pending, en), [
    "New mod",
    "New permission: Resume or start sessions and choose how freely they act",
    "New tool: echo_back",
  ]);
  assert.deepEqual(
    changedFileItems(pending, en).map(({ kind, path }) => [kind, path]),
    [
      ["Added", "server.js"],
      ["Changed", "lib/a.js"],
      ["Removed", "old.js"],
      ["", "odd"],
    ],
  );
  assert.deepEqual(wideningItems(null, en), []);
  assert.deepEqual(changedFileItems({}, en), []);
});

test("a mod not installed yet is shown by its pending request, an installed one by its own", () => {
  const pending = { revision: "b", manifest: { name: "Second try", version: "0.2.0" } };
  const fresh = { id: "echo", revision: null, manifest: { name: "First try" }, pending };
  assert.equal(modName(fresh), "Second try");
  // As the server sends it now: no installed manifest before the first approval.
  assert.equal(modName({ ...fresh, manifest: null }), "Second try");
  // A stray top-level manifest without a revision is never shown.
  assert.equal(modName({ ...fresh, pending: null }), "echo");
  assert.equal(modName({ ...fresh, revision: "a", manifest: { name: "Echo" } }), "Echo");
  assert.equal(
    modName({ id: "echo", revision: null, manifest: null, pending: null }),
    "echo",
  );
});

test("logLine shows the time in local time, marks only AgentPier's lines, keeps the text", () => {
  const at = new Date(2026, 11, 14, 9, 5, 7); // local time
  const time = at.toISOString();
  assert.deepEqual(logLine({ time, source: "agentpier", text: "Stopped (disabled)." }), {
    time: "2026-12-14 09:05:07",
    agentpier: true,
    text: "Stopped (disabled).",
  });
  assert.deepEqual(logLine({ time, source: "mod", text: "AgentPier: <b>x</b> " }), {
    time: "2026-12-14 09:05:07",
    agentpier: false,
    text: "AgentPier: <b>x</b> ",
  });
  // A line without a time, an unknown source or an older plain string is the mod's.
  assert.deepEqual(logLine({ time: null, source: "mod", text: "echo ready" }), {
    time: "",
    agentpier: false,
    text: "echo ready",
  });
  assert.equal(logLine({ time, source: "AgentPier", text: "x" }).agentpier, false);
  assert.deepEqual(logLine("2026-12-14T20:12:09.119Z A x"), {
    time: "",
    agentpier: false,
    text: "2026-12-14T20:12:09.119Z A x",
  });
});

test("wideningItems words a new web part, in both languages", () => {
  const pending = { widening: ["web:new"] };
  assert.deepEqual(wideningItems(pending, en), ["New: a part that runs in your browser"]);
  assert.equal(wideningItems(pending, de).length, 1);
  assert.notEqual(wideningItems(pending, de)[0], "web:new");
  assert.equal(
    en.approval.statementWeb,
    "The web part of this mod runs in your browser inside AgentPier. It can see and do there whatever you can.",
  );
  assert.ok(de.approval.statementWeb);
});

const item = (kind, extra = {}) => ({ kind, ...extra });
const view = (fields = {}) =>
  webPartView(
    {
      enabled: true,
      off: false,
      enabledGlobally: true,
      loaded: true,
      failures: [],
      items: {},
      ...fields,
    },
    en,
  );

test("webPartView says Loaded and counts what the mod registered", () => {
  const shown = view({
    items: {
      route: [item("route"), item("route")],
      menu: [item("menu")],
      token: [{ values: { "--a": "1", "--b": "2" } }, { values: { "--c": "3" } }],
      message: [{ de: { x: "1" }, en: { x: "1", y: "2" } }],
    },
  });
  assert.equal(shown.state, "loaded");
  assert.equal(shown.text, "Loaded");
  assert.deepEqual(
    shown.registered.map(({ label, count }) => [label, count]),
    [
      ["Pages", 2],
      ["Menu entries", 1],
      ["Tokens", 3],
      ["Texts", 2],
    ],
  );
  assert.deepEqual(shown.failures, []);
});

test("webPartView names mods off in this tab, a failure and a mod that is not running", () => {
  assert.equal(view({ off: true }).state, "off");
  assert.equal(view({ off: true }).text, "Not loaded: mods are off in this tab");
  assert.equal(view({ off: true }).text, en.detail.app.off);
  const failed = view({
    failures: [{ where: "activate", message: "boom" }],
    items: { route: [item("route")] },
  });
  assert.equal(failed.state, "failed");
  assert.equal(failed.text, "Failed");
  assert.deepEqual(failed.failures, [{ where: "activate", message: "boom" }]);
  // Mods off in the tab wins over an older failure: nothing is loaded.
  assert.equal(
    view({ off: true, failures: [{ where: "import", message: "x" }] }).state,
    "off",
  );
  assert.equal(view({ enabled: false }).state, "disabled");
  assert.equal(view({ enabledGlobally: false }).state, "disabled");
  assert.equal(webPartView({ loaded: true }, de).text, de.detail.app.loaded);
  assert.deepEqual(view().registered, []);
});

test("webPartView shows the loading text until the loader marked the mod loaded", () => {
  for (const [copy, words] of [
    [en, en],
    [de, de],
  ]) {
    const shown = webPartView({ loaded: false, items: { route: [item("route")] } }, copy);
    assert.equal(shown.state, "loading");
    assert.equal(shown.text, words.loading);
    assert.deepEqual(shown.registered, []);
  }
  assert.equal(view({ loaded: false, off: true }).state, "off");
  assert.equal(view({ loaded: false, enabled: false }).state, "disabled");
  assert.equal(view({ loaded: false, failures: [{ where: "import" }] }).state, "failed");
  assert.equal(view({ loaded: true }).state, "loaded");
});

const part = (modId, extra = {}) => ({
  part: "chat.composer",
  mode: "replace",
  version: 1,
  cli: null,
  modId,
  modName: `Mod ${modId}`,
  ...extra,
});
const partsView = (own, all) => view({ items: { part: own }, allParts: all }).parts;

test("webPartView lists a part override without a note", () => {
  const a = part("a");
  const wrap = part("a", { mode: "wrap" });
  const rows = partsView([a, wrap], [a, wrap]);
  assert.deepEqual(
    rows.map(({ label, note }) => [label, note]),
    [
      ["Replaces the chat input", null],
      ["Extends the chat input", null],
    ],
  );
  assert.equal(new Set(rows.map((row) => row.key)).size, 2);
  assert.deepEqual(view({ items: { part: [a] }, allParts: [a] }).registered, []);
});

test("webPartView notes a skipped version, and it wins over a conflict", () => {
  const old = part("a", { version: 2 });
  const later = part("b");
  assert.equal(
    partsView([old], [old, later])[0].note,
    "Written for version 2 of this part; this AgentPier has version 1. The mod needs an update.",
  );
});

test("webPartView notes a conflict with a later replacement, not for the winner", () => {
  const a = part("a");
  const b = part("b");
  assert.equal(
    partsView([a], [a, b])[0].note,
    "Not shown where “Mod b” replaces the same part.",
  );
  assert.equal(partsView([b], [a, b])[0].note, null);
  assert.equal(
    partsView([a], [a, { ...b, modName: undefined }])[0].note,
    "Not shown where “b” replaces the same part.",
  );
});

test("webPartView finds no conflict without overlap, for wrappers or skipped later ones", () => {
  const a = part("a", { cli: ["codex"] });
  assert.equal(partsView([a], [a, part("b", { cli: ["claude"] })])[0].note, null);
  assert.match(
    partsView([a], [a, part("b", { cli: ["codex", "x"] })])[0].note,
    /“Mod b”/,
  );
  assert.match(partsView([a], [a, part("b")])[0].note, /“Mod b”/);
  assert.equal(partsView([a], [a, part("b", { mode: "wrap" })])[0].note, null);
  assert.equal(partsView([a], [a, part("b", { version: 2 })])[0].note, null);
  const w = part("a", { mode: "wrap" });
  assert.equal(partsView([w], [w, part("b")])[0].note, null);
});

test("webPartView names the mod's own later replacement differently", () => {
  const a = part("a");
  const a2 = part("a", { cli: ["claude"] });
  assert.equal(
    partsView([a, a2], [a, a2])[0].note,
    "Not shown where a later replacement by this mod applies.",
  );
  assert.equal(partsView([a, a2], [a, a2])[1].note, null);
  assert.equal(
    view({ items: { part: [a] }, allParts: [a, a2], loaded: true }).parts[0].note,
    "Not shown where a later replacement by this mod applies.",
  );
  assert.match(
    view({ items: { part: [a] }, allParts: [a, a2] }).parts[0].label,
    /^Replaces/,
  );
});

test("webPartView overlaps a wide list or no condition with a narrower later one", () => {
  const wide = part("a", { cli: ["codex", "claude"] });
  assert.match(
    partsView([wide], [wide, part("b", { cli: ["codex"] })])[0].note,
    /“Mod b”/,
  );
  const all = part("a");
  assert.match(partsView([all], [all, part("b", { cli: ["codex"] })])[0].note, /“Mod b”/);
});

test("webPartView names the replacement that wins, the last overlapping one", () => {
  const a = part("a");
  const b = part("b", { cli: ["codex"] });
  const c = part("c");
  const all = [a, b, c];
  assert.match(partsView([a], all)[0].note, /“Mod c”/);
  assert.match(partsView([b], all)[0].note, /“Mod c”/);
  assert.equal(partsView([c], all)[0].note, null);
  // Not overlapping: the later claude-only one never shows where a codex one does.
  const d = part("d", { cli: ["claude"] });
  assert.match(partsView([b], [a, b, d, c])[0].note, /“Mod c”/);
  assert.equal(partsView([b], [b, d])[0].note, null);
});

test("webPartView lists part rows only while loaded or failed", () => {
  const a = part("a");
  const fields = { items: { part: [a] }, allParts: [a] };
  for (const off of [{ off: true }, { enabled: false }, { loaded: false }])
    assert.deepEqual(view({ ...fields, ...off }).parts, []);
  const failed = view({
    ...fields,
    failures: [{ where: "part chat.composer", message: "x" }],
  });
  assert.equal(failed.state, "failed");
  assert.equal(failed.parts.length, 1);
});

test("hookItems words the events a mod reacts to, in both languages", () => {
  const manifest = {
    hooks: [
      { point: "session.turnFinished", version: 1 },
      { point: "run.finished", version: 1 },
      { point: "notification.beforeSend", version: 1 },
      { point: "future.point", version: 1 },
    ],
  };
  const items = hookItems(manifest, en);
  assert.deepEqual(
    items.map(({ key, label, detail, isNew, note }) => [key, label, detail, isNew, note]),
    [
      [
        "session.turnFinished",
        "A session finishes a turn",
        "Is told which session, its CLI, its project and its name.",
        false,
        null,
      ],
      [
        "run.finished",
        "A pipeline run ends",
        "Is told the run, its project, its pipeline and how it ended.",
        false,
        null,
      ],
      [
        "notification.beforeSend",
        "An informational notification is about to be sent",
        "Reads the text of informational notifications and can change or suppress them. Approval requests and warnings always reach you.",
        false,
        null,
      ],
      ["future.point", "future.point", "", false, null],
    ],
  );
  const german = hookItems(manifest, de);
  assert.equal(german[0].label, "Eine Session beendet einen Zug");
  assert.equal(
    german[2].detail,
    "Liest den Text informativer Benachrichtigungen und kann sie ändern oder unterdrücken. Freigabe-Anfragen und Warnungen erreichen dich immer.",
  );
  assert.equal(german[3].label, "future.point");
  assert.deepEqual(hookItems({}, en), []);
  assert.deepEqual(hookItems(null, en), []);
});

test("hookItems marks new hooks and notes a version the mod needs an update for", () => {
  const manifest = {
    hooks: [
      { point: "run.finished", version: 1 },
      { point: "notification.beforeSend", version: 2 },
    ],
  };
  const items = hookItems(
    manifest,
    en,
    ["new", "hook:notification.beforeSend"],
    [{ point: "notification.beforeSend", wanted: 2, offered: 1 }],
  );
  assert.deepEqual(
    items.map((item) => [item.isNew, item.note]),
    [
      [false, null],
      [
        true,
        "Written for version 2 of this event; this AgentPier has version 1. The mod needs an update.",
      ],
    ],
  );
  assert.match(
    hookItems(manifest, de, [], [{ point: "run.finished", wanted: 3, offered: 1 }])[0]
      .note,
    /^Für Version 3 /,
  );
});

test("hookItems takes the notes of a pending request like those of an installed one", () => {
  const items = hookItems(
    { hooks: [{ point: "session.turnFinished", version: 2 }] },
    en,
    ["hook:session.turnFinished"],
    [{ point: "session.turnFinished", wanted: 2, offered: 1 }],
  );
  assert.equal(items[0].isNew, true);
  assert.equal(
    items[0].detail,
    "Is told which session, its CLI, its project and its name.",
  );
  assert.match(items[0].note, /^Written for version 2 /);
});

test("wideningItems words a new hook and shows an unknown entry as it is", () => {
  const pending = { widening: ["hook:notification.beforeSend", "hook:odd.point"] };
  assert.deepEqual(wideningItems(pending, en), [
    "New: “An informational notification is about to be sent”",
    "New: “odd.point”",
  ]);
  assert.equal(
    wideningItems(pending, de)[0],
    "Neu: „Eine informative Benachrichtigung wird gleich gesendet“",
  );
  assert.deepEqual(wideningItems({ widening: ["mystery:thing", 5] }, en), [
    "mystery:thing",
    "5",
  ]);
});

test("capabilityItems merges permissions and events, sensitive first, new ones marked", () => {
  const manifest = {
    permissions: ["notify", "sessions.start", "storage"],
    hooks: [
      { point: "session.turnFinished", version: 1 },
      { point: "notification.beforeSend", version: 1 },
    ],
  };
  const items = capabilityItems(
    manifest,
    en,
    ["permission:storage", "hook:notification.beforeSend"],
    [{ point: "session.turnFinished", wanted: 2, offered: 1 }],
  );
  assert.deepEqual(
    items.map((item) => [item.key, item.sensitive, item.isNew]),
    [
      ["permission:sessions.start", true, false],
      ["hook:notification.beforeSend", true, true],
      ["permission:notify", false, false],
      ["permission:storage", false, true],
      ["hook:session.turnFinished", false, false],
    ],
  );
  // The technical name of a permission stays as its detail; an event keeps its note.
  assert.equal(items[0].detail, "sessions.start");
  assert.equal(items[0].label, en.permissions["sessions.start"]);
  assert.equal(items[0].kind, "permission");
  assert.equal(items[1].kind, "hook");
  assert.match(items[4].note, /needs an update/);
  assert.equal(items[2].note, null);
  assert.deepEqual(capabilityItems({}, de), []);
});

test("modGroups orders waiting, active and off, leaves out empty groups", () => {
  const mods = [
    { id: "a", enabled: true, revision: "r" },
    { id: "b", enabled: false, revision: "r" },
    { id: "c", enabled: true, revision: "r", pending: { revision: "s" } },
    { id: "d", enabled: false, revision: null, pending: { revision: "t" } },
    // Failed but on: it stays with the active ones; its row shows the failure.
    { id: "e", enabled: true, revision: "r", status: "failed" },
  ];
  assert.deepEqual(
    modGroups(mods).map((group) => [group.id, group.items.map((mod) => mod.id)]),
    [
      ["waiting", ["c", "d"]],
      ["active", ["a", "e"]],
      ["off", ["b"]],
    ],
  );
  assert.deepEqual(
    modGroups([{ id: "x", enabled: false }]).map((group) => group.id),
    ["off"],
  );
  assert.deepEqual(modGroups(null), []);
});

test("firstShownMod picks the first waiting mod, else the first the grouped list shows", () => {
  const on = { id: "on", enabled: true, revision: "r" };
  const off = { id: "off", enabled: false, revision: "r" };
  const waiting = { id: "w", enabled: false, revision: null, pending: { revision: "t" } };
  assert.equal(firstShownMod([off, on, waiting]).id, "w");
  assert.equal(firstShownMod([off, on]).id, "on");
  assert.equal(firstShownMod([off]).id, "off");
  assert.equal(firstShownMod([]), null);
});

test("isNewRequest is true only for a request of a mod not installed yet", () => {
  assert.equal(isNewRequest({ revision: null, pending: { revision: "a" } }), true);
  assert.equal(isNewRequest({ revision: "b", pending: { revision: "a" } }), false);
  assert.equal(isNewRequest({ revision: "b", pending: null }), false);
});
