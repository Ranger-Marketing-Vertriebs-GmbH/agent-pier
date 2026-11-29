import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BridgeStore,
  bridgeName,
} from "../../server/features/device-bridges/bridge-store.js";

// The paired device bridges in `<data>/devices/bridges.json`.
const hash = (n) => String(n).padStart(64, "0");

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-store-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, "devices", "bridges.json");
  return { dataDir, file, read: () => JSON.parse(fs.readFileSync(file, "utf8")) };
}

test("a bridge gets an id and a private file that holds only its token's hash", (t) => {
  const { dataDir, file, read } = fixture(t);
  const store = new BridgeStore({ dataDir, now: () => 1700 });
  assert.deepEqual(store.list(), []);
  assert.equal(fs.existsSync(file), false);
  const record = store.create({
    name: "  Studio Mac  ",
    tokenHash: hash(1),
    origin: "http://127.0.0.1:4380",
  });
  assert.match(record.id, /^b-[0-9a-f]{12}$/);
  assert.deepEqual(record, {
    id: record.id,
    name: "Studio Mac",
    createdAt: 1700,
    lastSeenAt: null,
    origin: "http://127.0.0.1:4380",
  });
  assert.deepEqual(read(), {
    version: 1,
    bridges: [{ ...record, tokenHash: hash(1) }],
    retired: [],
  });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(store.get(record.id), record);
  assert.deepEqual(store.byTokenHash(hash(1)), record);
  assert.equal(store.byTokenHash(hash(2)), null);
  assert.equal(store.byTokenHash("not a hash"), null);
  assert.throws(() => store.get("b-000000000000"), {
    code: "DEVICE_BRIDGE_NOT_FOUND",
    status: 404,
  });
  // Another instance reads the same bridges.
  assert.deepEqual(new BridgeStore({ dataDir }).list(), [record]);
});

test("the token hash never appears in what the store hands out", (t) => {
  const { dataDir } = fixture(t);
  const store = new BridgeStore({ dataDir });
  const created = store.create({ name: "Laptop", tokenHash: hash(7), origin: "" });
  const replaced = store.replace(created.id, {
    tokenHash: hash(8),
    name: "Laptop 2",
    origin: "https://agentpier.example.ts.net",
  });
  for (const value of [
    created,
    replaced,
    store.get(created.id),
    store.byTokenHash(hash(8)),
    ...store.list(),
    store.rename(created.id, "Desk"),
  ])
    assert.equal(JSON.stringify(value).includes("tokenHash"), false);
  assert.equal(JSON.stringify(store.list()).includes(hash(8)), false);
  // The replaced token no longer names the bridge; the new one does, with its id.
  assert.equal(store.byTokenHash(hash(7)), null);
  assert.equal(store.byTokenHash(hash(8)).id, created.id);
  assert.equal(store.get(created.id).name, "Desk");
  // What the store hands out is a copy.
  store.get(created.id).name = "changed";
  assert.equal(store.get(created.id).name, "Desk");
});

test("ids are never reused", (t) => {
  const { dataDir } = fixture(t);
  // A seeded random whose every id draw yields the removed id first, then a new one.
  const seeded = (removed) => {
    let fresh = 0;
    let first = true;
    return (size) => {
      if (removed() && first) {
        first = false;
        return Buffer.from(removed().slice(2), "hex");
      }
      first = true;
      return Buffer.from((++fresh).toString(16).padStart(size * 2, "0"), "hex");
    };
  };
  let removed = null;
  const store = new BridgeStore({ dataDir, random: seeded(() => removed) });
  const first = store.create({ name: "One", tokenHash: hash(1), origin: "" });
  store.remove(first.id);
  removed = first.id;
  assert.throws(() => store.get(first.id), { code: "DEVICE_BRIDGE_NOT_FOUND" });
  const ids = new Set();
  for (let n = 0; n < 1000; n++)
    ids.add(store.create({ name: `B${n}`, tokenHash: hash(n + 2), origin: "" }).id);
  assert.equal(ids.size, 1000);
  assert.equal(ids.has(first.id), false);
  // The retired id survives a restart too.
  const again = new BridgeStore({ dataDir, random: seeded(() => removed) });
  assert.equal(again.list().length, 1000);
  const made = again.create({ name: "After", tokenHash: hash(5000), origin: "" });
  assert.notEqual(made.id, first.id);
});

test("a damaged file is kept aside and the store starts empty", (t) => {
  const { dataDir, file } = fixture(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"version":1,"bridges":[{"id":"b-0000');
  const lines = [];
  const store = new BridgeStore({
    dataDir,
    now: () => 42,
    log: (line) => lines.push(line),
  });
  assert.deepEqual(store.list(), []);
  const aside = `${file}.damaged-42`;
  assert.equal(fs.existsSync(aside), true);
  assert.equal(fs.statSync(aside).mode & 0o777, 0o600);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /bridges\.json was damaged/);
  assert.match(lines[0], /bridges\.json\.damaged-42/);
  assert.match(lines[0], /paired again/);
  // Nothing was written over the damaged file before it was kept aside; a new
  // bridge is written over it afterwards.
  store.create({ name: "New", tokenHash: hash(3), origin: "" });
  assert.equal(new BridgeStore({ dataDir }).list().length, 1);
});

test("records that are no bridges are dropped and the file is kept aside", (t) => {
  const { dataDir, file } = fixture(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const good = {
    id: "b-00000000000a",
    name: "Good",
    tokenHash: hash(1),
    createdAt: 1,
    lastSeenAt: null,
    origin: "",
  };
  fs.writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      bridges: [good, { id: "b-1", name: "Bad" }],
      retired: ["b-00000000000b"],
    }),
  );
  const lines = [];
  const store = new BridgeStore({
    dataDir,
    now: () => 7,
    log: (line) => lines.push(line),
  });
  assert.deepEqual(
    store.list().map((bridge) => bridge.id),
    ["b-00000000000a"],
  );
  assert.equal(fs.existsSync(`${file}.damaged-7`), true);
  assert.equal(lines.length, 1);
});

test("seen() writes at most once a minute per bridge", (t) => {
  const { dataDir } = fixture(t);
  const writes = [];
  let time = 1000;
  const store = new BridgeStore({
    dataDir,
    now: () => time,
    write: (file, value) => {
      writes.push(structuredClone(value));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value));
    },
  });
  const one = store.create({ name: "One", tokenHash: hash(1), origin: "" });
  const two = store.create({ name: "Two", tokenHash: hash(2), origin: "" });
  writes.length = 0;
  store.seen(one.id, 10_000);
  store.seen(one.id, 30_000);
  store.seen(one.id, 69_999);
  assert.equal(writes.length, 1);
  assert.equal(store.get(one.id).lastSeenAt, 10_000);
  store.seen(one.id, 70_000);
  assert.equal(writes.length, 2);
  assert.equal(store.get(one.id).lastSeenAt, 70_000);
  // Another bridge has its own minute.
  store.seen(two.id, 70_001);
  assert.equal(writes.length, 3);
  // A forced write (the end of a link) is never held back.
  store.seen(one.id, 70_500, { force: true });
  assert.equal(writes.length, 4);
  assert.equal(store.get(one.id).lastSeenAt, 70_500);
  writes.length = 3;
  // A removed bridge is not seen.
  store.remove(two.id);
  store.seen(two.id, 500_000);
  assert.equal(writes.length, 4);
});

test("a name is 1 to 64 characters without control characters", () => {
  assert.equal(bridgeName("  Studio  "), "Studio");
  assert.equal(bridgeName("x".repeat(64)), "x".repeat(64));
  assert.equal(bridgeName("👋".repeat(64)), "👋".repeat(64));
  for (const value of ["", "   ", "x".repeat(65), "a\nb", "a\u0007", 5, null, undefined])
    assert.throws(() => bridgeName(value), {
      code: "DEVICE_BRIDGE_NAME_INVALID",
      status: 400,
    });
});
