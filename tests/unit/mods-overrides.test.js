import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRegistry } from "../../web/lib/mods/registry.js";
import { createModApi } from "../../web/lib/mods/mod-api.js";
import { applyTokens } from "../../web/lib/mods/tokens.js";
import { applyIcons, iconPath } from "../../web/lib/mods/icons.js";
import { applyMessages } from "../../web/lib/mods/messages.js";
import {
  copyName,
  getMessageOverridesVersion,
  subscribeLanguage,
  withLanguage,
} from "../../web/lib/i18n/index.js";
import { modsCopy } from "../../web/lib/i18n/messages/mods.js";

const root = path.resolve(import.meta.dirname, "../..");

function fakeRoot() {
  const values = new Map();
  return {
    values,
    style: {
      setProperty: (name, value) => values.set(name, value),
      removeProperty: (name) => values.delete(name),
    },
  };
}

function setup(...ids) {
  const registry = createRegistry();
  registry.setOrder(ids);
  const apis = Object.fromEntries(
    ids.map((id) => [
      id,
      createModApi({
        mod: { id, version: "1.0.0", name: id },
        registry,
        React: {},
        navigate: () => {},
        request: async () => null,
        language: () => "en",
      }),
    ]),
  );
  return { registry, apis };
}

test("a token is written and removed when its mod is cleared", () => {
  const { registry, apis } = setup("a");
  const element = fakeRoot();
  apis.a.tokens.set({ "--orange-500": "#ff0000" });
  applyTokens(registry.list("token"), element);
  assert.equal(element.values.get("--orange-500"), "#ff0000");
  registry.clear("a");
  applyTokens(registry.list("token"), element);
  assert.equal(element.values.has("--orange-500"), false);
});

test("the later mod's token wins and the earlier applies once it is cleared", () => {
  const { registry, apis } = setup("a", "b");
  const element = fakeRoot();
  apis.b.tokens.set({ "--orange-500": "#00ff00" });
  apis.a.tokens.set({ "--orange-500": "#ff0000" });
  applyTokens(registry.list("token"), element);
  assert.equal(element.values.get("--orange-500"), "#00ff00");
  registry.clear("b");
  applyTokens(registry.list("token"), element);
  assert.equal(element.values.get("--orange-500"), "#ff0000");
});

test("unknown tokens, the keyboard inset and unsafe values are refused", () => {
  const { apis } = setup("a");
  const set = (values) => () => apis.a.tokens.set(values);
  assert.throws(set({ "--no-such-token": "1px" }), /api\.tokens\.set: --no-such-token/);
  assert.throws(set({ "--keyboard-inset": "0px" }), /api\.tokens\.set: --keyboard-inset/);
  assert.throws(set({ "--orange-500": "url(x)" }), /api\.tokens\.set: --orange-500/);
  assert.throws(set({ "--orange-500": "red; color: blue" }), TypeError);
  assert.throws(set({ "--orange-500": "x".repeat(201) }), TypeError);
});

test("an icon replacement is returned until its mod is cleared", () => {
  const { registry, apis } = setup("a");
  apis.a.icons.replace("plus", "M1 1h22");
  applyIcons(registry.list("icon"));
  assert.equal(iconPath("plus", "builtin"), "M1 1h22");
  assert.equal(iconPath("check", "builtin"), "builtin");
  registry.clear("a");
  applyIcons(registry.list("icon"));
  assert.equal(iconPath("plus", "builtin"), "builtin");
});

test("unknown icons and path data with markup are refused", () => {
  const { apis } = setup("a");
  assert.throws(() => apis.a.icons.replace("nope", "M1 1"), /api\.icons\.replace: nope/);
  assert.throws(
    () => apis.a.icons.replace("plus", "M1 1<script>"),
    /api\.icons\.replace/,
  );
  assert.throws(() => apis.a.icons.replace("plus", "M".repeat(4001)), TypeError);
});

test("an English override changes English only and notifies the language store", () => {
  const { registry, apis } = setup("a");
  const original = withLanguage("en", () => modsCopy.title);
  let notified = 0;
  const stop = subscribeLanguage(() => notified++);
  const before = getMessageOverridesVersion();
  apis.a.messages.override({ en: { "modsCopy.title": "Plugins" } });
  applyMessages(registry.list("message"));
  assert.equal(
    withLanguage("en", () => modsCopy.title),
    "Plugins",
  );
  assert.equal(
    withLanguage("de", () => modsCopy.title),
    "Mods",
  );
  assert.ok(notified > 0);
  assert.notEqual(getMessageOverridesVersion(), before);
  registry.clear("a");
  applyMessages(registry.list("message"));
  assert.equal(
    withLanguage("en", () => modsCopy.title),
    original,
  );
  stop();
});

test("nested messages can be overridden; the later mod wins", () => {
  const { registry, apis } = setup("a", "b");
  apis.a.messages.override({ de: { "modsCopy.page.notAvailableTitle": "A" } });
  apis.b.messages.override({ de: { "modsCopy.page.notAvailableTitle": "B" } });
  applyMessages(registry.list("message"));
  assert.equal(
    withLanguage("de", () => modsCopy.page.notAvailableTitle),
    "B",
  );
  registry.clear("a");
  registry.clear("b");
  applyMessages(registry.list("message"));
});

test("unknown keys, function messages and long values are refused", () => {
  const { apis } = setup("a");
  const override = (texts) => () => apis.a.messages.override(texts);
  assert.throws(override({ en: { "modsCopy.nope": "x" } }), /modsCopy\.nope/);
  assert.throws(override({ en: { "noSuchCopy.title": "x" } }), /noSuchCopy\.title/);
  assert.throws(override({ de: { "modsCopy.version": "x" } }), /modsCopy\.version/);
  assert.throws(override({ de: { "modsCopy.page": "x" } }), /modsCopy\.page/);
  assert.throws(override({ en: { "modsCopy.title": "x".repeat(2001) } }), TypeError);
  assert.throws(override({ en: { "modsCopy.title": 3 } }), TypeError);
});

test("every copy of every messages module registers its own export name", async () => {
  const folder = path.join(root, "web/lib/i18n/messages");
  for (const file of fs.readdirSync(folder).filter((name) => name.endsWith(".js"))) {
    const exports = await import(pathToFileURL(path.join(folder, file)).href);
    for (const [name, value] of Object.entries(exports)) {
      if (typeof value !== "object" || value === null) continue;
      assert.equal(copyName(value), name, `${file}: ${name}`);
    }
  }
});
