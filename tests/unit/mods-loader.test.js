import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createRegistry } from "../../web/lib/mods/registry.js";
import { createModLoader } from "../../web/lib/mods/mod-loader.js";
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

test("a mod removed while it activates leaves no items behind", async () => {
  let release;
  const { sync, menu } = setup({
    "/api/mods/a/web/r1/main.mjs": {
      async activate(api) {
        await new Promise((resolve) => (release = resolve));
        api.sidebar.add({ id: "late", label: "Late", path: "" });
      },
    },
  });
  const first = sync(topic(record("a", 0)));
  const second = sync(topic());
  await new Promise((resolve) => setTimeout(resolve, 5));
  release?.();
  await Promise.all([first, second]);
  assert.deepEqual(menu(), []);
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
