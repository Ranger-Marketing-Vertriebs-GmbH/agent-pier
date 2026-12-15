import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createRegistry } from "../../web/lib/mods/registry.js";
import { createModLoader, settledWithoutList } from "../../web/lib/mods/mod-loader.js";
import { createModsOff } from "../../web/lib/mods/mods-off.js";

const record = (id, order, entry = `/api/mods/${id}/web/r1/main.mjs`, extra = {}) => ({
  id,
  order,
  enabled: true,
  revision: "r1",
  manifest: { id, name: id.toUpperCase(), version: "1.0.0" },
  web: entry ? { entry } : null,
  ...extra,
});
const topic = (...mods) => ({ enabledGlobally: true, mods });

// A module that adds one menu entry and counts activations and disposals.
function menuModule(log, name) {
  return {
    activate(api) {
      log.push(`activate ${name}`);
      api.sidebar.add({ id: "home", label: name, path: "" });
      return () => log.push(`dispose ${name}`);
    },
  };
}

function setup(modules, options = {}) {
  const registry = createRegistry();
  const imported = [];
  const loader = createModLoader({
    registry,
    React,
    navigate: () => {},
    request: async () => ({}),
    language: () => "en",
    modsOff: () => false,
    timeoutMs: 50,
    ...options,
  });
  const importModule = async (url) => {
    imported.push(url);
    const module = modules[url];
    if (typeof module === "function") return module();
    if (!module) throw new Error(`no module at ${url}`);
    return module;
  };
  const sync = (data) => loader.syncMods(data, { importModule });
  const menu = () => registry.list("menu").map((item) => item.id);
  return { registry, imported, sync, menu };
}

test("two mods load in the owner's order", async () => {
  const log = [];
  const { sync, menu } = setup({
    "/api/mods/a/web/r1/main.mjs": menuModule(log, "a"),
    "/api/mods/b/web/r1/main.mjs": menuModule(log, "b"),
  });
  await sync(topic(record("a", 1), record("b", 0)));
  assert.deepEqual(log, ["activate b", "activate a"]);
  assert.deepEqual(menu(), ["mod:b:home", "mod:a:home"]);
});

for (const [label, module] of [
  ["a rejecting import", () => Promise.reject(new Error("syntax"))],
  [
    "a throwing activate",
    {
      activate(api) {
        api.sidebar.add({ id: "half", label: "Half", path: "" });
        throw new Error("boom");
      },
    },
  ],
  [
    "an activate that never resolves",
    {
      activate(api) {
        api.sidebar.add({ id: "half", label: "Half", path: "" });
        return new Promise(() => {});
      },
    },
  ],
]) {
  test(`${label} records one failure and leaves the other mod in place`, async () => {
    const log = [];
    const { registry, sync, menu } = setup({
      "/api/mods/bad/web/r1/main.mjs": module,
      "/api/mods/good/web/r1/main.mjs": menuModule(log, "good"),
    });
    await sync(topic(record("bad", 0), record("good", 1)));
    assert.deepEqual(menu(), ["mod:good:home"]);
    const failures = registry.failures();
    assert.equal(failures.length, 1);
    assert.equal(failures[0].modId, "bad");
    // The same entry is not tried again on the next update.
    await sync(topic(record("bad", 0), record("good", 1)));
    assert.equal(registry.failures().length, 1);
    assert.deepEqual(log, ["activate good"]);
  });
}

test("disabling a record removes exactly its items and calls its dispose", async () => {
  const log = [];
  const { registry, sync, menu } = setup({
    "/api/mods/a/web/r1/main.mjs": menuModule(log, "a"),
    "/api/mods/b/web/r1/main.mjs": menuModule(log, "b"),
  });
  await sync(topic(record("a", 0), record("b", 1)));
  await sync(topic(record("a", 0, null, { enabled: false }), record("b", 1)));
  assert.deepEqual(menu(), ["mod:b:home"]);
  assert.deepEqual(log, ["activate a", "activate b", "dispose a"]);
  assert.equal(registry.failures().length, 0);
});

test("a changed entry disposes the old one and loads the new one once", async () => {
  const log = [];
  const { sync, menu, imported } = setup({
    "/api/mods/a/web/r1/main.mjs": menuModule(log, "r1"),
    "/api/mods/a/web/r2/main.mjs": menuModule(log, "r2"),
  });
  await sync(topic(record("a", 0)));
  const next = topic(record("a", 0, "/api/mods/a/web/r2/main.mjs"));
  // Overlapping updates (rapid pushes, StrictMode's double effect) load it once.
  await Promise.all([sync(next), sync(next), sync(next)]);
  assert.deepEqual(log, ["activate r1", "dispose r1", "activate r2"]);
  assert.deepEqual(imported, [
    "/api/mods/a/web/r1/main.mjs",
    "/api/mods/a/web/r2/main.mjs",
  ]);
  assert.deepEqual(menu(), ["mod:a:home"]);
});

test("a mod counts as loaded once its activate finished, not while it runs or after a dispose", async () => {
  const log = [];
  let release;
  const slow = {
    activate: () => new Promise((resolve) => (release = () => resolve(() => {}))),
  };
  const { registry, sync } = setup(
    {
      "/api/mods/a/web/r1/main.mjs": slow,
      "/api/mods/b/web/r1/main.mjs": menuModule(log, "b"),
      "/api/mods/c/web/r1/main.mjs": {
        activate() {
          throw new Error("boom");
        },
      },
    },
    { timeoutMs: 1000 },
  );
  const pending = sync(topic(record("a", 0), record("b", 1), record("c", 2)));
  await tick(10);
  assert.equal(registry.isLoaded("a"), false);
  assert.equal(registry.isLoaded("b"), true);
  assert.equal(registry.isLoaded("c"), false);
  release();
  await pending;
  assert.equal(registry.isLoaded("a"), true);
  await sync(topic(record("a", 0, null, { enabled: false }), record("b", 1)));
  assert.equal(registry.isLoaded("a"), false);
  assert.equal(registry.isLoaded("b"), true);
});

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

test("a mod removed while it activates refuses late items and is disposed", async () => {
  const log = [];
  let release;
  let modApi;
  const { sync, menu } = setup(
    {
      "/api/mods/a/web/r1/main.mjs": {
        async activate(api) {
          modApi = api;
          log.push("activate");
          await new Promise((resolve) => (release = resolve));
          try {
            api.sidebar.add({ id: "late", label: "Late", path: "" });
          } catch {
            log.push("late add refused");
          }
          return () => log.push("dispose");
        },
      },
    },
    { timeoutMs: 1000 },
  );
  const first = sync(topic(record("a", 0)));
  await tick(5);
  assert.deepEqual(log, ["activate"]);
  // The topic without the mod, while its activate still runs.
  const second = sync(topic());
  release();
  await Promise.all([first, second]);
  await tick();
  await assert.rejects(modApi.request("notes"), /no longer active/);
  assert.deepEqual(log, ["activate", "late add refused", "dispose"]);
  assert.deepEqual(menu(), []);
});

test("an activate resolving after the limit is disposed and adds nothing", async () => {
  const log = [];
  const { registry, sync, menu } = setup({
    "/api/mods/a/web/r1/main.mjs": {
      async activate(api) {
        await tick(80);
        try {
          api.sidebar.add({ id: "late", label: "Late", path: "" });
        } catch {
          log.push("late add refused");
        }
        return () => log.push("dispose");
      },
    },
  });
  await sync(topic(record("a", 0)));
  assert.equal(registry.failures()[0].where, "activate");
  await tick(60);
  assert.deepEqual(log, ["late add refused", "dispose"]);
  assert.deepEqual(menu(), []);
});

test("a hung mod does not delay another mod's items", async () => {
  const log = [];
  const { sync, menu } = setup(
    {
      "/api/mods/a/web/r1/main.mjs": { activate: () => new Promise(() => {}) },
      "/api/mods/b/web/r1/main.mjs": menuModule(log, "b"),
    },
    { timeoutMs: 1000 },
  );
  sync(topic(record("a", 0), record("b", 1)));
  await tick(20);
  assert.deepEqual(menu(), ["mod:b:home"]);
});

test("a dispose failure stays visible while the new entry loads", async () => {
  const { registry, sync } = setup({
    "/api/mods/a/web/r1/main.mjs": {
      activate: () => () => {
        throw new Error("dispose broke");
      },
    },
    "/api/mods/a/web/r2/main.mjs": { activate: () => {} },
  });
  await sync(topic(record("a", 0)));
  await sync(topic(record("a", 0, "/api/mods/a/web/r2/main.mjs")));
  assert.deepEqual(
    registry.failures().map((failure) => failure.where),
    ["dispose"],
  );
});

test("synced waits for every pending load, also across a second update", async () => {
  let release;
  const { registry, sync } = setup(
    {
      "/api/mods/a/web/r1/main.mjs": {
        activate: () => new Promise((resolve) => (release = resolve)),
      },
      "/api/mods/b/web/r1/main.mjs": { activate: () => {} },
    },
    { timeoutMs: 1000 },
  );
  sync(topic(record("a", 0)));
  await tick(5);
  assert.equal(registry.synced(), false);
  await sync(topic(record("a", 0), record("b", 1)));
  assert.equal(registry.synced(), false);
  release();
  await tick(5);
  assert.equal(registry.synced(), true);
});

test("an empty list marks synced at once", async () => {
  const { registry, sync } = setup({});
  await sync(topic());
  assert.equal(registry.synced(), true);
});

test("settledWithoutList: an error before any list, mods off, server switch off", () => {
  assert.equal(settledWithoutList({ data: null, error: "down", off: false }), true);
  assert.equal(settledWithoutList({ data: null, error: "", off: true }), true);
  assert.equal(
    settledWithoutList({ data: { enabledGlobally: false, mods: [] }, off: false }),
    true,
  );
  assert.equal(settledWithoutList({ data: null, error: "", off: false }), false);
  assert.equal(settledWithoutList({ data: topic(), error: "down", off: false }), false);
});

test("a mod removed during its import is never activated", async () => {
  const log = [];
  let finishImport;
  const { sync, menu } = setup(
    {
      "/api/mods/a/web/r1/main.mjs": () =>
        new Promise((resolve) => (finishImport = () => resolve(menuModule(log, "a")))),
    },
    { timeoutMs: 1000 },
  );
  const first = sync(topic(record("a", 0)));
  await tick(5);
  await sync(topic());
  finishImport();
  await first;
  assert.deepEqual(log, []);
  assert.deepEqual(menu(), []);
});

test("a mod that leaves the list takes its failures with it", async () => {
  const { registry, sync } = setup({
    "/api/mods/a/web/r1/main.mjs": () => Promise.reject(new Error("syntax")),
  });
  await sync(topic(record("a", 0)));
  assert.equal(registry.failures().length, 1);
  await sync(topic());
  assert.equal(registry.failures().length, 0);
});

test("nothing loads when mods are off in the tab or on the server", async () => {
  const log = [];
  const modules = { "/api/mods/a/web/r1/main.mjs": menuModule(log, "a") };
  const off = setup(modules, { modsOff: () => true });
  await off.sync(topic(record("a", 0)));
  const server = setup(modules);
  await server.sync({ enabledGlobally: false, mods: [record("a", 0)] });
  assert.deepEqual(log, []);
  assert.deepEqual(off.imported, []);
  assert.deepEqual(server.imported, []);
});

test("?mods=off is kept in sessionStorage until turned on again", () => {
  const store = new Map();
  const storage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  const first = createModsOff({ storage, location: { search: "?mods=off" } });
  assert.equal(first.modsOff(), true);
  const later = createModsOff({ storage, location: { search: "" } });
  assert.equal(later.modsOff(), true);
  later.turnModsOn();
  assert.equal(later.modsOff(), false);
  later.turnModsOff();
  assert.equal(store.get("agentpier-mods-off"), "1");
  const bare = createModsOff({});
  assert.equal(bare.modsOff(), false);
});
