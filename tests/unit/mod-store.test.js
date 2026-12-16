import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  MAX_MODS,
  ModStore,
  parseLogLine,
} from "../../server/features/mods/mod-store.js";

let tmp, dataDir, root, store, changes;

const manifest = (extra = {}) => ({
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  apiVersion: 1,
  ...extra,
});

function draft(name, files = {}, mod = manifest()) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "mod.json"), JSON.stringify(mod));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const args = (sourceDir) => ({ sourceDir, rootDir: root, sessionId: "s1" });
const installedDir = () => path.join(dataDir, "mods", "installed");
const folders = (id = "demo") => {
  try {
    return fs.readdirSync(path.join(installedDir(), id)).sort();
  } catch {
    return [];
  }
};

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mod-store-")));
  dataDir = path.join(tmp, "data");
  root = path.join(tmp, "root");
  fs.mkdirSync(root);
  changes = 0;
  store = new ModStore({ dataDir, onChange: () => changes++ });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("intake copies a draft and names the revision by content", async () => {
  const dir = draft("d", { "server.js": "export {};" });
  const a = await store.intake(args(dir));
  const b = await store.intake(args(dir));
  assert.equal(a.id, "demo");
  assert.match(a.revision, /^[0-9a-f]{16}$/);
  assert.equal(a.revision, b.revision);
  assert.deepEqual(a.widening, ["new"]);
  assert.deepEqual(a.changedFiles, ["added: mod.json", "added: server.js"]);
  assert.ok(fs.existsSync(path.join(store.revisionDir("demo", a.revision), "server.js")));
  assert.deepEqual(folders(), [a.revision]);
  fs.writeFileSync(path.join(dir, "server.js"), "export const x = 1;");
  assert.notEqual((await store.intake(args(dir))).revision, a.revision);
});

test("intake refuses symlinks, escapes and oversized drafts", async () => {
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "secret"), "x");
  const withSymlink = () => {
    const dir = draft("link");
    fs.symlinkSync(path.join(outside, "secret"), path.join(dir, "l.js"));
    return args(dir);
  };
  const withDirSymlink = () => {
    const dir = draft("dirlink");
    fs.symlinkSync(outside, path.join(dir, "sub"));
    return args(dir);
  };
  const rootSymlink = () => {
    const link = path.join(root, "rootlink");
    fs.symlinkSync(outside, link);
    return args(link);
  };
  const outsideRoot = () => {
    fs.writeFileSync(path.join(outside, "mod.json"), JSON.stringify(manifest()));
    return args(outside);
  };
  const dotdot = () => args(path.join(root, "..", "outside"));
  const with201Files = () => {
    const files = {};
    for (let i = 0; i < 200; i++) files[`f${i}.txt`] = "x";
    return args(draft("many", files));
  };
  const with6MiB = () =>
    args(
      draft("big", {
        "a.bin": "x".repeat(3 * 1024 * 1024),
        "b.bin": "x".repeat(3 * 1024 * 1024),
      }),
    );
  const fifo = () => {
    const dir = draft("fifo");
    return import("node:child_process").then(({ execFileSync }) => {
      execFileSync("mkfifo", [path.join(dir, "pipe")]);
      return args(dir);
    });
  };
  const noManifest = () => {
    const dir = path.join(root, "nomod");
    fs.mkdirSync(dir);
    return args(dir);
  };
  for (const make of [
    withSymlink,
    withDirSymlink,
    rootSymlink,
    outsideRoot,
    dotdot,
    with201Files,
    with6MiB,
    fifo,
    noManifest,
  ])
    await assert.rejects(store.intake(await make()), { code: "MOD_DRAFT_REFUSED" });
  assert.ok(
    !fs.existsSync(installedDir()) || fs.readdirSync(installedDir()).length === 0,
  );
});

test("intake reports an invalid manifest and leaves nothing behind", async () => {
  const dir = draft("bad", {}, { id: "Bad" });
  await assert.rejects(store.intake(args(dir)), { code: "MOD_MANIFEST_INVALID" });
  assert.ok(
    !fs.existsSync(installedDir()) || fs.readdirSync(installedDir()).length === 0,
  );
});

test("changedFiles lists added, changed and removed paths against the active revision", async () => {
  const dir = draft("d", { "a.js": "1", "b.js": "1", "n/node_modules/x.js": "1" });
  const first = await store.intake(args(dir));
  store.setPending("demo", { ...first, sessionId: "s1", createdAt: "t" });
  store.activate("demo", first.revision);
  fs.writeFileSync(path.join(dir, "a.js"), "2");
  fs.rmSync(path.join(dir, "b.js"));
  fs.writeFileSync(path.join(dir, "c.js"), "1");
  const second = await store.intake(args(dir));
  assert.deepEqual(second.changedFiles, [
    "changed: a.js",
    "removed: b.js",
    "added: c.js",
  ]);
  assert.deepEqual(second.widening, []);
});

test("setPending creates a record, replaced pending folders are removed", async () => {
  const dir = draft("d", { "a.js": "1" });
  const one = await store.intake(args(dir));
  store.setPending("demo", { ...one, sessionId: "s1", createdAt: "t" });
  const record = store.get("demo");
  assert.equal(record.revision, null);
  assert.equal(record.enabled, false);
  assert.equal(record.developmentMode, false);
  assert.equal(record.projectIds, "all");
  assert.equal(record.appliesTo, null);
  assert.equal(record.startLimitPerHour, 6);
  assert.equal(record.order, 0);
  assert.equal(record.manifest.id, "demo");
  assert.equal(record.pending.revision, one.revision);
  fs.writeFileSync(path.join(dir, "a.js"), "2");
  const two = await store.intake(args(dir));
  store.setPending("demo", { ...two, sessionId: "s1", createdAt: "t" });
  assert.deepEqual(folders(), [two.revision]);
  store.setPending("demo", null);
  assert.deepEqual(folders(), []);
  assert.equal(store.get("demo").pending, null);
});

test("activate keeps one previous revision and rollback swaps them", async () => {
  const dir = draft("d", { "a.js": "1" });
  const revs = [];
  for (const text of ["1", "2", "3"]) {
    fs.writeFileSync(path.join(dir, "a.js"), text);
    const r = await store.intake(args(dir));
    store.setPending("demo", { ...r, sessionId: "s1", createdAt: "t" });
    store.activate("demo", r.revision);
    revs.push(r.revision);
  }
  const record = store.get("demo");
  assert.equal(record.revision, revs[2]);
  assert.equal(record.previousRevision, revs[1]);
  assert.equal(record.pending, null);
  assert.deepEqual(folders(), [revs[1], revs[2]].sort());
  store.rollback("demo");
  assert.equal(store.get("demo").revision, revs[1]);
  assert.equal(store.get("demo").previousRevision, revs[2]);
  store.rollback("demo");
  assert.equal(store.get("demo").revision, revs[2]);
  assert.throws(() => store.activate("demo", "0".repeat(16)), {
    code: "MOD_REVISION_UNKNOWN",
  });
  assert.throws(() => store.get("nope"), { code: "MOD_UNKNOWN", status: 404 });
});

test("rollback without a previous revision is refused", async () => {
  const r = await store.intake(args(draft("d")));
  store.setPending("demo", { ...r, sessionId: "s1", createdAt: "t" });
  store.activate("demo", r.revision);
  assert.throws(() => store.rollback("demo"), { code: "MOD_NO_PREVIOUS" });
});

test("patch changes settings and rejects unknown or invalid fields", async () => {
  const r = await store.intake(args(draft("d")));
  store.setPending("demo", { ...r, sessionId: "s1", createdAt: "t" });
  store.patch("demo", { enabled: true, order: 3, projectIds: ["p1"], appliesTo: "all" });
  const record = store.get("demo");
  assert.equal(record.enabled, true);
  assert.equal(record.order, 3);
  assert.deepEqual(record.projectIds, ["p1"]);
  assert.throws(() => store.patch("demo", { revision: "x" }), {
    code: "MOD_FIELD_INVALID",
  });
  assert.throws(() => store.patch("demo", { enabled: "yes" }), {
    code: "MOD_FIELD_INVALID",
  });
  assert.deepEqual(
    store.list().map((m) => m.id),
    ["demo"],
  );
  assert.ok(changes > 0);
});

test("remove keeps storage unless deleteData", async () => {
  const r = await store.intake(args(draft("d")));
  store.setPending("demo", { ...r, sessionId: "s1", createdAt: "t" });
  fs.mkdirSync(store.storageDir("demo"), { recursive: true });
  fs.writeFileSync(path.join(store.storageDir("demo"), "k"), "v");
  store.remove("demo", { deleteData: false });
  assert.throws(() => store.get("demo"), { code: "MOD_UNKNOWN" });
  assert.deepEqual(folders(), []);
  assert.ok(fs.existsSync(path.join(store.storageDir("demo"), "k")));
  store.setPending("demo", { ...r, sessionId: "s1", createdAt: "t" });
  store.remove("demo", { deleteData: true });
  assert.ok(!fs.existsSync(store.storageDir("demo")));
});

const texts = (lines) => lines.map((line) => line.text);

test("log lines carry their time and who wrote them; capped at 1 MiB, read by tail", () => {
  for (let i = 0; i < 3; i++) store.appendLog("demo", `line ${i}`, "mod");
  store.appendLog("demo", "Stopped (disabled).", "agentpier");
  const lines = store.readLog("demo", { tail: 3 });
  assert.ok(
    lines.every((line) => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(line.time)),
  );
  assert.deepEqual(
    lines.map(({ source, text }) => [source, text]),
    [
      ["mod", "line 1"],
      ["mod", "line 2"],
      ["agentpier", "Stopped (disabled)."],
    ],
  );
  // The source is the caller's, never read from the text: a mod line that imitates
  // AgentPier's text or the stored format stays the mod's, verbatim.
  for (const forged of [
    "AgentPier: stopped (disabled).",
    "2020-01-01T00:00:00.000Z A Stopped (disabled).",
    "  spaced  ",
  ]) {
    store.appendLog("demo", forged, "mod");
    assert.deepEqual(store.readLog("demo", { tail: 1 })[0].source, "mod");
    assert.equal(store.readLog("demo", { tail: 1 })[0].text, forged);
  }
  assert.throws(() => store.appendLog("demo", "x"), /source/);
  assert.throws(() => store.appendLog("demo", "x", "A"), /source/);
  assert.deepEqual(store.readLog("other"), []);
  const big = "x".repeat(1000);
  for (let i = 0; i < 1300; i++) store.appendLog("demo", `${i} ${big}`, "mod");
  const file = path.join(dataDir, "mods", "logs", "demo.log");
  assert.ok(fs.statSync(file).size <= 1024 * 1024);
  const tail = texts(store.readLog("demo", { tail: 1 }));
  assert.ok(tail[0].startsWith("1299 "));
  assert.ok(
    texts(store.readLog("demo", { tail: 5000 })).every((l) => /^\d+ x+$/.test(l)),
  );
});

test("parseLogLine: lines of older files are the mod's and have no time", () => {
  assert.deepEqual(parseLogLine("AgentPier: stopped (disabled)."), {
    time: null,
    source: "mod",
    text: "AgentPier: stopped (disabled).",
  });
  // A time without a source letter (stage 1 before this change) is not AgentPier's.
  assert.deepEqual(parseLogLine("2026-12-14T20:12:09.119Z Reminder started"), {
    time: null,
    source: "mod",
    text: "2026-12-14T20:12:09.119Z Reminder started",
  });
  assert.deepEqual(
    parseLogLine("2026-12-14T20:12:09.119Z M 2026-12-14T20:12:09.119Z A x"),
    {
      time: "2026-12-14T20:12:09.119Z",
      source: "mod",
      text: "2026-12-14T20:12:09.119Z A x",
    },
  );
});

test("an unreadable index is reported and never overwritten", async () => {
  const r = await store.intake(args(draft("d")));
  store.setPending("demo", { ...r, sessionId: "s1", createdAt: "t" });
  const file = path.join(dataDir, "mods", "index.json");
  for (const broken of ["{ not json", "null", JSON.stringify({ mods: [] })]) {
    fs.writeFileSync(file, broken);
    const expected = { code: "MOD_INDEX_UNREADABLE", status: 500 };
    assert.throws(() => store.list(), expected);
    assert.throws(() => store.get("demo"), expected);
    assert.throws(() => store.patch("demo", { enabled: true }), expected);
    assert.throws(() => store.setPending("demo", null), expected);
    assert.throws(() => store.remove("demo"), expected);
    await assert.rejects(store.intake(args(draft("d"))), expected);
    assert.equal(fs.readFileSync(file, "utf8"), broken);
  }
});

test("at most 50 mods: a 51st is refused before anything is written", async () => {
  const add = async (id) => {
    const made = await store.intake(args(draft(id, {}, manifest({ id }))));
    store.setPending(id, { ...made, sessionId: "s1", createdAt: "t" });
    return made;
  };
  for (let i = 0; i < MAX_MODS; i++) await add(`mod-${i}`);
  assert.equal(store.list().length, 50);
  await assert.rejects(
    add("one-more"),
    (error) =>
      error.code === "MOD_LIMIT" && error.status === 409 && /50/.test(error.message),
  );
  assert.deepEqual(folders("one-more"), []);
  // An existing mod can still be submitted again, with new code.
  const again = await add("mod-3");
  assert.equal(store.get("mod-3").pending.revision, again.revision);
  const changed = draft("mod-3b", { "a.js": "1" }, manifest({ id: "mod-3" }));
  await store.intake(args(changed));
  // Deleting a mod frees its slot.
  store.remove("mod-0", { deleteData: true });
  await add("one-more");
  assert.equal(store.list().length, 50);
});

test("the reserved id docs: a new mod is refused, one that already has it keeps working", async () => {
  await assert.rejects(store.intake(args(draft("n", {}, manifest({ id: "docs" })))), {
    code: "MOD_MANIFEST_INVALID",
    issues: ["id: is reserved"],
  });
  assert.deepEqual(folders("docs"), []);
  // A mod installed as "docs" before the id was reserved.
  const first = await store.intake(args(draft("d", { "a.js": "1" })));
  store.setPending("demo", { ...first, sessionId: "s1", createdAt: "t" });
  store.activate("demo", first.revision);
  const modsDir = path.join(dataDir, "mods");
  const index = JSON.parse(fs.readFileSync(path.join(modsDir, "index.json"), "utf8"));
  index.mods.docs = {
    ...index.mods.demo,
    id: "docs",
    manifest: { ...index.mods.demo.manifest, id: "docs" },
  };
  delete index.mods.demo;
  fs.writeFileSync(path.join(modsDir, "index.json"), JSON.stringify(index));
  fs.renameSync(path.join(installedDir(), "demo"), path.join(installedDir(), "docs"));
  const stored = path.join(installedDir(), "docs", first.revision, "mod.json");
  fs.writeFileSync(stored, JSON.stringify(manifest({ id: "docs" })));
  const legacy = new ModStore({ dataDir, onChange: () => {} });
  assert.deepEqual(
    legacy.list().map((record) => record.id),
    ["docs"],
  );
  assert.equal(legacy.get("docs").manifest.id, "docs");
  const update = await legacy.intake(
    args(draft("u", { "a.js": "2" }, manifest({ id: "docs" }))),
  );
  legacy.setPending("docs", { ...update, sessionId: "s1", createdAt: "t" });
  legacy.activate("docs", update.revision);
  legacy.rollback("docs");
  assert.equal(legacy.get("docs").revision, first.revision);
  legacy.remove("docs", { deleteData: true });
  assert.deepEqual(legacy.list(), []);
});
