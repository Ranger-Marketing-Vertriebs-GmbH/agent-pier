import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionMetadataCache } from "../../server/features/sessions/session-metadata-cache.js";
import { SessionManager } from "../../server/features/sessions/session-manager.js";

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "session-metadata-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a cached record is reread after any write to its file", async (t) => {
  const dir = directory(t);
  const file = path.join(dir, "s1.json");
  fs.writeFileSync(file, JSON.stringify({ id: "s1", name: "one" }));
  const cache = new SessionMetadataCache();
  const first = await cache.read(file);
  assert.equal(first.name, "one");
  // Each read is a new object: a caller's change never reaches the next read.
  first.name = "changed by a caller";
  assert.equal((await cache.read(file)).name, "one");
  // An atomic replacement (a new inode), as the manager saves.
  const temporary = path.join(dir, "tmp");
  fs.writeFileSync(temporary, JSON.stringify({ id: "s1", name: "two" }));
  fs.renameSync(temporary, file);
  assert.equal((await cache.read(file)).name, "two");
  // A write in place of the same length.
  fs.writeFileSync(file, JSON.stringify({ id: "s1", name: "six" }));
  assert.equal((await cache.read(file)).name, "six");
  fs.rmSync(file);
  await assert.rejects(cache.read(file), { code: "ENOENT" });
  assert.equal(cache.entries.size, 0);
});

test("the manager's metadata follows its own saves and writes behind its back", async (t) => {
  const dataDir = directory(t);
  const manager = new SessionManager({ dataDir });
  await manager.ready;
  const session = { id: "s1", name: "one", status: "stopped", createdAt: "2026-11-01" };
  await manager.save(session);
  assert.equal((await manager.metadata("s1")).name, "one");
  await manager.save({ ...session, name: "two" });
  assert.equal((await manager.metadata("s1")).name, "two");
  fs.writeFileSync(
    path.join(manager.directory, "s1.json"),
    JSON.stringify({ ...session, name: "three" }),
  );
  assert.equal((await manager.metadata("s1")).name, "three");
  fs.rmSync(path.join(manager.directory, "s1.json"));
  await assert.rejects(manager.metadata("s1"), { status: 404 });
});
