// Mod pages in the address (/m/<id>/<page…>) and the menu group of mod entries.
import test from "node:test";
import assert from "node:assert/strict";
import { appDocumentPath } from "../../server/http/security.js";
import { readRoute, routePath } from "../../web/app/routes.js";
import {
  menuGroups,
  menuGroupsWithMods,
  modEntryActive,
} from "../../web/app/sidebar-menu-model.js";

const read = (address) => readRoute(new URL(address, "http://localhost"));

test("mod page addresses round-trip and are served as the app document", () => {
  for (const [address, page] of [
    ["/m/quick-notes", ""],
    ["/m/quick-notes/list", "list"],
    ["/m/quick-notes/a/b/c", "a/b/c"],
  ]) {
    const route = read(address);
    assert.deepEqual(route, { view: "mod-page", modId: "quick-notes", page });
    assert.equal(routePath(route), address);
    assert.equal(appDocumentPath.test(address), true, address);
  }
});

test("malformed mod page addresses are missing and not the app document", () => {
  for (const address of [
    "/m/quick-notes/a/b/c/d",
    "/m/Bad",
    "/m/x--y",
    "/m/quick-notes/Up",
    "/m/quick-notes/a//b",
    "/m",
    "/m/",
  ]) {
    assert.equal(read(address).view, "missing", address);
    assert.equal(appDocumentPath.test(address), false, address);
  }
});

const item = (modId, path, label = { de: modId, en: modId }) => ({
  id: `mod:${modId}:${path || "home"}`,
  modId,
  label,
  icon: "grid",
  path,
});

test("the menu gets a Mods group after Set up while mod entries exist", () => {
  assert.deepEqual(menuGroupsWithMods([]), menuGroups);
  const entries = [item("alpha", ""), item("beta", "list")];
  const groups = menuGroupsWithMods(entries);
  assert.equal(groups.length, menuGroups.length + 1);
  const last = groups.at(-1);
  assert.equal(last.id, "modPages");
  assert.deepEqual(
    last.entries.map((entry) => entry.mod),
    entries,
  );
  assert.deepEqual(groups.slice(0, -1), menuGroups);
});

test("a mod entry is active on its own page only", () => {
  const entry = item("alpha", "list");
  assert.equal(modEntryActive(entry, read("/m/alpha/list")), true);
  assert.equal(modEntryActive(entry, read("/m/alpha")), false);
  assert.equal(modEntryActive(entry, read("/m/beta/list")), false);
  assert.equal(modEntryActive(entry, read("/mods")), false);
  assert.equal(modEntryActive(entry, null), false);
});
