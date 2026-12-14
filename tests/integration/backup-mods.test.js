import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Backup } from "../../server/features/operations/backup.js";
import { Restore } from "../../server/features/operations/restore.js";
import { ModStore } from "../../server/features/mods/mod-store.js";
import { loadArchive } from "../helpers/backup-archive.js";

async function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-bm-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "live");
  fs.mkdirSync(dataDir);
  const store = new ModStore({ dataDir });
  const draft = (id, files = {}) => {
    const dir = path.join(root, `draft-${id}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "mod.json"),
      JSON.stringify({ id, name: id, version: "1.0.0", apiVersion: 1 }),
    );
    for (const [rel, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
    }
    return { sourceDir: dir, rootDir: root };
  };
  const install = async (id, files) => {
    const made = await store.intake(draft(id, files));
    store.setPending(id, { ...made, sessionId: "s1", createdAt: "t" });
    store.activate(id, made.revision, { submittedBy: "s1" });
    return made.revision;
  };
  return { root, dataDir, store, draft, install };
}
async function backupAndRestore(root, dataDir) {
  const made = await new Backup({ dataDir }).create({
    includeHistory: false,
    withCredentials: false,
  });
  const target = path.join(root, "restored");
  await new Restore({ dataDir }).apply({ archive: made.file, targetDataDir: target });
  return { made, target };
}

test("a restore brings mods back switched off with their data", async (t) => {
  const { root, dataDir, store, install } = await setup(t);
  const revision = await install("demo", {
    "index.mjs": "export default 1;",
    "node_modules/dep/index.js": "module.exports = 1;",
  });
  store.patch("demo", { enabled: true, developmentMode: true });
  const storage = path.join(dataDir, "mods/storage/demo");
  fs.mkdirSync(storage, { recursive: true });
  fs.writeFileSync(path.join(storage, "kv.json"), JSON.stringify({ a: 1 }));
  fs.mkdirSync(path.join(dataDir, "mods/logs"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "mods/logs/demo.log"), "secret log\n");

  const { made, target } = await backupAndRestore(root, dataDir);
  const names = loadArchive(made.file).files.map((f) => f.path);
  assert.ok(names.includes("mods/index.json"));
  assert.ok(names.includes(`mods/installed/demo/${revision}/index.mjs`));
  assert.ok(names.includes(`mods/installed/demo/${revision}/node_modules/dep/index.js`));
  assert.ok(names.includes("mods/storage/demo/kv.json"));
  assert.equal(
    names.some((name) => name.startsWith("mods/logs")),
    false,
  );
  assert.ok(made.manifest.omissions.some((item) => item.includes("mods/logs")));

  const [back] = new ModStore({ dataDir: target }).list();
  assert.equal(back.id, "demo");
  assert.equal(back.enabled, false);
  assert.equal(back.developmentMode, false);
  assert.equal(back.pending, null);
  assert.equal(back.submittedBy, null);
  assert.equal(back.revision, revision);
  assert.equal(
    fs.readFileSync(
      path.join(target, `mods/installed/demo/${revision}/index.mjs`),
      "utf8",
    ),
    "export default 1;",
  );
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(target, "mods/storage/demo/kv.json"), "utf8")),
    { a: 1 },
  );
  assert.equal(fs.existsSync(path.join(target, "mods/logs")), false);
});

test("a restore drops a pending-only mod and an open request", async (t) => {
  const { root, dataDir, store, draft, install } = await setup(t);
  const first = await install("kept", { "a.mjs": "1" });
  const next = await store.intake(draft("kept", { "a.mjs": "2" }));
  store.setPending("kept", { ...next, sessionId: "s2", createdAt: "t" });
  const only = await store.intake(draft("fresh"));
  store.setPending("fresh", { ...only, sessionId: "s2", createdAt: "t" });

  const { target } = await backupAndRestore(root, dataDir);
  const restored = new ModStore({ dataDir: target });
  assert.deepEqual(
    restored.list().map((mod) => mod.id),
    ["kept"],
  );
  const [kept] = restored.list();
  assert.equal(kept.pending, null);
  assert.equal(kept.revision, first);
  assert.equal(fs.existsSync(path.join(target, "mods/installed/fresh")), false);
  assert.equal(
    fs.existsSync(path.join(target, "mods/installed/kept", next.revision)),
    false,
  );
});

test("a restore forgets a revision whose folder is not in the backup", async (t) => {
  const { root, dataDir, store, install } = await setup(t);
  const first = await install("demo", { "a.mjs": "1" });
  const index = path.join(dataDir, "mods/index.json");
  const value = JSON.parse(fs.readFileSync(index, "utf8"));
  value.mods.demo.previousRevision = "0".repeat(16);
  fs.writeFileSync(index, JSON.stringify(value));
  void store;
  const { target } = await backupAndRestore(root, dataDir);
  const [back] = new ModStore({ dataDir: target }).list();
  assert.equal(back.revision, first);
  assert.equal(back.previousRevision, null);
});

test("a backup skips the temporary files of a mod write in progress", async (t) => {
  const { root, dataDir, install } = await setup(t);
  await install("demo", { "a.mjs": "1" });
  const modDir = path.join(dataDir, "mods/installed/demo/.incoming-x");
  fs.mkdirSync(modDir, { recursive: true });
  fs.writeFileSync(path.join(modDir, "a.mjs"), "half");
  const storage = path.join(dataDir, "mods/storage/demo");
  fs.mkdirSync(storage, { recursive: true });
  fs.writeFileSync(path.join(storage, "kv.json"), "{}");
  fs.writeFileSync(path.join(storage, "kv.json.abc.tmp"), "{");
  const { made, target } = await backupAndRestore(root, dataDir);
  const names = loadArchive(made.file).files.map((f) => f.path);
  assert.equal(
    names.some((name) => name.includes(".incoming-") || name.endsWith(".tmp")),
    false,
  );
  assert.equal(new ModStore({ dataDir: target }).list().length, 1);
});
