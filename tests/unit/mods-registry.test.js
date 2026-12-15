import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { createRegistry, MOD_ITEM_KINDS } from "../../web/lib/mods/registry.js";
import { createModApi } from "../../web/lib/mods/mod-api.js";
import "../../web/lib/i18n/messages/mods.js";

const mod = { id: "quick-notes", version: "1.0.0", name: "Quick notes" };
const page = () => null;

function apiFor(registry, extra = {}) {
  return createModApi({
    mod,
    registry,
    React,
    navigate: () => {},
    request: async () => ({}),
    language: () => "en",
    ...extra,
  });
}

test("ids come out namespaced with the mod id and display name", () => {
  const registry = createRegistry();
  const api = apiFor(registry);
  api.routes.add({ path: "list", component: page, title: "List" });
  api.sidebar.add({ id: "notes", label: "Notes", icon: "edit", path: "list" });
  api.search.add({ id: "notes", label: { de: "Notizen", en: "Notes" }, path: "" });
  api.commands.add({ id: "new-note", label: "New note", aliases: ["add"], run() {} });
  const [route] = registry.list("route");
  assert.equal(route.id, "mod:quick-notes:list");
  assert.equal(route.modId, "quick-notes");
  assert.equal(route.modName, "Quick notes");
  assert.equal(route.component, page);
  assert.equal(registry.list("menu")[0].id, "mod:quick-notes:notes");
  assert.equal(registry.list("menu")[0].url, "/m/quick-notes/list");
  assert.deepEqual(registry.list("search")[0].label, { de: "Notizen", en: "Notes" });
  assert.equal(registry.list("search")[0].url, "/m/quick-notes");
  const [command] = registry.list("command");
  assert.equal(command.id, "mod:quick-notes:new-note");
  assert.deepEqual(command.label, { de: "New note", en: "New note" });
  assert.deepEqual(command.aliases, { de: ["add"], en: ["add"] });
});

test("a second add with the same id from the same mod throws", () => {
  const registry = createRegistry();
  const api = apiFor(registry);
  api.sidebar.add({ id: "notes", label: "Notes", path: "" });
  assert.throws(
    () => api.sidebar.add({ id: "notes", label: "Again", path: "" }),
    /notes/,
  );
  assert.equal(registry.list("menu").length, 1);
});

test("registering calls refuse bad arguments with a TypeError naming the field", () => {
  const api = apiFor(createRegistry());
  assert.throws(
    () => api.routes.add({ path: "a/b/c/d", component: page }),
    (error) =>
      error instanceof TypeError &&
      /routes\.add/.test(error.message) &&
      /path/.test(error.message),
  );
  assert.throws(() => api.routes.add({ path: "", component: "x" }), /component/);
  assert.throws(() => api.sidebar.add({ id: "Bad", label: "x", path: "" }), /id/);
  assert.throws(() => api.parts.add("nowhere", page), /area/);
  assert.throws(() => api.tokens.set("x"), /tokens\.set/);
  assert.throws(() => api.icons.replace("edit", 3), /icons\.replace: edit/);
  assert.throws(() => api.messages.override({ de: 1 }), /de/);
  assert.throws(() => api.commands.add({ id: "x", label: "X", run: 1 }), /run/);
});

test("list follows the owner's order, then registration order; clear removes one mod", () => {
  const registry = createRegistry();
  registry.setOrder(["b", "a"]);
  registry.add("menu", "a", { id: "mod:a:one" });
  registry.add("menu", "b", { id: "mod:b:one" });
  const removeTwo = registry.add("menu", "a", { id: "mod:a:two" });
  assert.deepEqual(
    registry.list("menu").map((item) => item.id),
    ["mod:b:one", "mod:a:one", "mod:a:two"],
  );
  removeTwo();
  registry.clear("b");
  assert.deepEqual(
    registry.list("menu").map((item) => item.id),
    ["mod:a:one"],
  );
});

test("subscribers hear changes and list snapshots stay stable between them", () => {
  const registry = createRegistry();
  let heard = 0;
  const stop = registry.subscribe(() => heard++);
  const before = registry.list("token");
  assert.equal(registry.list("token"), before);
  registry.add("token", "a", { values: { "--x": "1" } });
  assert.equal(heard, 1);
  assert.notEqual(registry.list("token"), before);
  registry.fail("a", "activate", new Error("boom"));
  assert.equal(heard, 2);
  assert.deepEqual(
    registry.failures().map(({ modId, where, message }) => ({ modId, where, message })),
    [{ modId: "a", where: "activate", message: "boom" }],
  );
  stop();
  registry.clear("a");
  assert.equal(heard, 2);
  assert.throws(() => registry.add("nope", "a", {}), TypeError);
});

test("parts, tokens, icons and messages register items of their kind", () => {
  const registry = createRegistry();
  const api = apiFor(registry);
  api.parts.add("session.header", page, { cli: ["claude"] });
  api.tokens.set({ "--accent": "red" });
  api.icons.replace("edit", "M0 0h1");
  api.messages.override({ de: { "modsCopy.title": "A" }, en: { "modsCopy.title": "A" } });
  assert.equal(registry.list("area")[0].area, "session.header");
  assert.deepEqual(registry.list("area")[0].cli, ["claude"]);
  assert.deepEqual(registry.list("token")[0].values, { "--accent": "red" });
  assert.equal(registry.list("icon")[0].name, "edit");
  assert.deepEqual(registry.list("message")[0].en, { "modsCopy.title": "A" });
});

test("api basics: mod, h, pageUrl, navigate, request, live and language", async () => {
  const calls = [];
  const api = apiFor(createRegistry(), {
    navigate: (route) => calls.push(["navigate", route]),
    request: async (...args) => {
      calls.push(["request", ...args]);
      return { ok: true };
    },
    useTopic: (name) => ({ name }),
  });
  assert.deepEqual(api.mod, { id: "quick-notes", version: "1.0.0" });
  assert.equal(api.h, React.createElement);
  assert.equal(api.pageUrl(""), "/m/quick-notes");
  assert.equal(api.pageUrl("a/b"), "/m/quick-notes/a/b");
  api.navigate("list");
  assert.deepEqual(await api.request("/notes", { method: "POST", body: { a: 1 } }), {
    ok: true,
  });
  assert.deepEqual(calls, [
    ["navigate", { view: "mod-page", modId: "quick-notes", page: "list" }],
    ["request", "/mods/quick-notes/x/notes", "POST", { a: 1 }],
  ]);
  assert.deepEqual(api.live.useTopic("feed"), { name: "mod.quick-notes.feed" });
  assert.throws(() => api.live.useTopic("bad name"), /name/);
  assert.equal(api.language(), "en");
  assert.throws(() => api.navigate("a/b/c/d"), /path/);
});

test("api.request keeps its path below the mod's routes", async () => {
  const seen = [];
  const api = apiFor(createRegistry(), { request: async (path) => seen.push(path) });
  const escapes = [
    "../b/x/y",
    "%2e%2e/b",
    "a/../../b",
    "https://x",
    "//x",
    "a%2fb",
    "a\\b",
    "a#b",
    "./a",
    ".\t./.\t./other/approve",
    ".\n./.\n./other/approve",
  ];
  for (const path of escapes)
    assert.throws(
      () => api.request(path),
      (error) => error instanceof TypeError && /api\.request: path/.test(error.message),
      path,
    );
  await api.request("notes/1?full=1&x=../y");
  await api.request("notes/");
  assert.deepEqual(seen, [
    "/mods/quick-notes/x/notes/1?full=1&x=../y",
    "/mods/quick-notes/x/notes",
  ]);
});

test("an inactive api refuses requests and navigation; parts.add takes null options", async () => {
  let active = true;
  const navigated = [];
  const registry = createRegistry();
  const api = apiFor(registry, {
    isActive: () => active,
    navigate: (route) => navigated.push(route),
  });
  api.parts.add("sidebar", page, null);
  assert.equal(registry.list("area")[0].cli, null);
  active = false;
  api.navigate("");
  assert.deepEqual(navigated, []);
  await assert.rejects(api.request("x"), /no longer active/);
});

test("the registry knows when the loader finished its first sync", () => {
  const registry = createRegistry();
  let notified = 0;
  registry.subscribe(() => notified++);
  assert.equal(registry.synced(), false);
  registry.markSynced();
  registry.markSynced();
  assert.equal(registry.synced(), true);
  assert.equal(notified, 1);
});

test("part items are listed in owner order and removed with their mod", () => {
  assert.ok(MOD_ITEM_KINDS.includes("part"));
  const registry = createRegistry();
  registry.setOrder(["b", "m"]);
  registry.add("part", "m", { part: "chat.composer", mode: "wrap", version: 1 });
  registry.add("part", "b", { part: "chat.composer", mode: "replace", version: 1 });
  assert.deepEqual(
    registry.list("part").map((one) => one.modId),
    ["b", "m"],
  );
  registry.clear("m");
  assert.deepEqual(
    registry.list("part").map((one) => one.modId),
    ["b"],
  );
});

test("api.parts.replace and wrap register an override of a host part", () => {
  const registry = createRegistry();
  const api = apiFor(registry);
  const remove = api.parts.replace("chat.composer", page, { version: 1 });
  api.parts.wrap("chat.composer", page, { version: 1, cli: "claude" });
  const [replaced, wrapped] = registry.list("part");
  assert.deepEqual(
    { ...replaced, id: undefined, modId: undefined, modName: undefined },
    {
      id: undefined,
      modId: undefined,
      modName: undefined,
      part: "chat.composer",
      mode: "replace",
      version: 1,
      component: page,
      cli: null,
    },
  );
  assert.equal(wrapped.mode, "wrap");
  assert.deepEqual(wrapped.cli, ["claude"]);
  assert.deepEqual(registry.failures(), []);
  remove();
  assert.equal(registry.list("part").length, 1);
});

test("api.parts.replace and wrap check their arguments", () => {
  const api = apiFor(createRegistry());
  for (const call of ["replace", "wrap"]) {
    const run =
      (...args) =>
      () =>
        api.parts[call](...args);
    assert.throws(run("chat.nothing", page, { version: 1 }), (error) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /chat\.composer/);
      return true;
    });
    assert.throws(run("Chat", page, { version: 1 }), TypeError);
    for (const version of [undefined, 0, 1.5, "1", -1])
      assert.throws(run("chat.composer", page, { version }), /version/);
    assert.throws(run("chat.composer", page), /version/);
    assert.throws(run("chat.composer", "nope", { version: 1 }), /component/);
    assert.throws(run("chat.composer", page, { version: 1, cli: 3 }), /cli/);
    assert.throws(run("chat.composer", page, { version: 1, cli: [] }), /non-empty list/);
  }
  assert.throws(() => api.parts.add("sidebar", page, { cli: [] }), /non-empty list/);
});

test("an override written for another version registers and records a web failure", () => {
  const registry = createRegistry();
  const api = apiFor(registry);
  api.parts.replace("chat.composer", page, { version: 2 });
  assert.equal(registry.list("part")[0].version, 2);
  const [failure] = registry.failures();
  assert.equal(registry.failures().length, 1);
  assert.equal(failure.modId, "quick-notes");
  assert.equal(failure.where, "part chat.composer");
  assert.equal(failure.message, "written for version 2, this AgentPier offers version 1");
});

test("api.parts.replace and wrap refuse like the other calls once the api is revoked", () => {
  const registry = createRegistry();
  const revoked = {
    ...registry,
    add() {
      throw new Error("mod quick-notes is no longer active");
    },
  };
  const api = apiFor(revoked);
  assert.throws(
    () => api.parts.replace("chat.composer", page, { version: 2 }),
    /no longer active/,
  );
  assert.throws(
    () => api.parts.wrap("chat.composer", page, { version: 1 }),
    /no longer active/,
  );
  assert.deepEqual(registry.failures(), []);
});
