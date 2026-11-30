import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserStore } from "../../server/features/browsers/browser-store.js";

function open(t, dataDir) {
  const dir = dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "browser-store-"));
  if (!dataDir) t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let changes = 0;
  const store = new BrowserStore({
    dataDir: dir,
    now: () => 42,
    onChange: () => changes++,
  });
  return { dir, store, changes: () => changes };
}

test("create stores a trimmed browser with defaults and survives a restart", (t) => {
  const { dir, store, changes } = open(t);
  const made = store.create({ name: "  Shop  " });
  assert.match(made.id, /^b-[0-9a-f]{12}$/);
  assert.equal(made.name, "Shop");
  assert.equal(made.headless, false);
  assert.equal(made.allowPrivateNetwork, false);
  assert.deepEqual(made.projectIds, []);
  assert.equal(changes(), 1);
  assert.deepEqual(open(t, dir).store.get(made.id), made);
  assert.equal(store.folder(made.id), path.join(dir, "browsers", made.id));
});

test("create refuses a taken name case-insensitively with BROWSER_NAME_TAKEN", (t) => {
  const { store } = open(t);
  store.create({ name: "Shop" });
  assert.throws(() => store.create({ name: " shop " }), { code: "BROWSER_NAME_TAKEN" });
  assert.throws(() => store.create({ name: "" }), { code: "BROWSER_INVALID" });
  assert.throws(() => store.create({ name: "x".repeat(61) }), {
    code: "BROWSER_INVALID",
  });
});

test("update changes fields, keeps names unique and refuses an unknown id", (t) => {
  const { store } = open(t);
  const a = store.create({ name: "A" });
  const b = store.create({ name: "B" });
  assert.equal(store.update(a.id, { projectIds: ["p1"], headless: true }).headless, true);
  assert.deepEqual(store.get(a.id).projectIds, ["p1"]);
  assert.throws(() => store.update(b.id, { name: "a" }), { code: "BROWSER_NAME_TAKEN" });
  assert.equal(store.update(a.id, { name: "a" }).name, "a");
  assert.throws(() => store.update("b-000000000000", {}), { code: "BROWSER_NOT_FOUND" });
});

test("remove and touch", (t) => {
  const { store } = open(t);
  const a = store.create({ name: "A" });
  store.touch(a.id);
  assert.equal(store.get(a.id).lastUsedAt, 42);
  assert.equal(store.remove(a.id), true);
  assert.equal(store.remove(a.id), false);
  assert.deepEqual(store.list(), []);
});

test("a damaged file holds no browsers", (t) => {
  const { dir } = open(t);
  fs.mkdirSync(path.join(dir, "browsers"), { recursive: true });
  fs.writeFileSync(path.join(dir, "browsers", "browsers.json"), "{ nope");
  assert.deepEqual(open(t, dir).store.list(), []);
});
