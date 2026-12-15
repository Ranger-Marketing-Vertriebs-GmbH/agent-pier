import test from "node:test";
import assert from "node:assert/strict";
import { createModHooks } from "../../server/features/mods/mod-hooks.js";

const record = (extra = {}) => ({
  id: "m1",
  enabled: true,
  revision: "r1",
  manifest: { hooks: [{ point: "notification.beforeSend", version: 1 }] },
  projectIds: "all",
  ...extra,
});

function fixture({ records, enabledGlobally = true } = {}) {
  const reads = { list: 0 };
  const store = {
    list: () => {
      reads.list += 1;
      return records;
    },
  };
  const supervisor = { status: () => ({ state: "running" }), call: async () => ({}) };
  const hooks = createModHooks({}, { store, supervisor, log: () => {}, enabledGlobally });
  return { hooks, reads, records };
}

test("the mod records are read once, not on every poll, until the store changes", () => {
  const { hooks, reads } = fixture({ records: [record()] });
  for (let i = 0; i < 5; i += 1) assert.equal(hooks.has("notification.beforeSend"), true);
  assert.equal(reads.list, 1);
  hooks.invalidate();
  hooks.has("notification.beforeSend");
  assert.equal(reads.list, 2);
});

test("a store that cannot be read is not remembered", () => {
  let broken = true;
  const store = {
    list: () => {
      if (broken) throw new Error("unreadable");
      return [record()];
    },
  };
  const supervisor = { status: () => ({ state: "running" }), call: async () => ({}) };
  const hooks = createModHooks(
    {},
    { store, supervisor, log: () => {}, enabledGlobally: true },
  );
  assert.equal(hooks.has("notification.beforeSend"), false);
  broken = false;
  assert.equal(hooks.has("notification.beforeSend"), true);
});

test("an outdated hook is noted by the one rule of hook-points, active or not", () => {
  const stale = record({
    enabled: false,
    manifest: { hooks: [{ point: "notification.beforeSend", version: 2 }] },
  });
  const { hooks } = fixture({ records: [stale] });
  const expected = [{ point: "notification.beforeSend", wanted: 2, offered: 1 }];
  assert.deepEqual(
    hooks.skippedFor(stale),
    expected.map((note) => ({ modId: "m1", ...note })),
  );
  const off = fixture({ records: [stale], enabledGlobally: false });
  assert.deepEqual(off.hooks.skippedFor(stale), []);
  assert.deepEqual(hooks.skippedFor({ id: "x", manifest: null }), []);
});
