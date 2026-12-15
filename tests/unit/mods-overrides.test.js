import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRegistry } from "../../web/lib/mods/registry.js";
import { createModApi } from "../../web/lib/mods/mod-api.js";
import { applyTokens, checkTokens } from "../../web/lib/mods/tokens.js";
import { applyIcons, iconPath } from "../../web/lib/mods/icons.js";
import { applyMessages } from "../../web/lib/mods/messages.js";
import {
  copyName,
  getMessageOverridesVersion,
  localizedCopy,
  subscribeLanguage,
  withLanguage,
} from "../../web/lib/i18n/index.js";
import { modsCopy } from "../../web/lib/i18n/messages/mods.js";

const root = path.resolve(import.meta.dirname, "../..");

// The icon and text stores are module-wide: reset them after every test.
afterEach(() => {
  applyIcons([]);
  applyMessages([]);
});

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
  const failures = [];
  const apply = () =>
    applyMessages(registry.list("message"), (modId, message) =>
      failures.push([modId, message]),
    );
  return { registry, apis, failures, apply };
}

const en = (read) => withLanguage("en", read);
const de = (read) => withLanguage("de", read);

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
  for (const name of [
    "--keyboard-inset",
    "--visual-viewport-top",
    "--visual-viewport-height",
  ])
    assert.throws(() => checkTokens("api.tokens.set", { [name]: "0px" }), TypeError);
  assert.throws(set({ "--orange-500": "url(x)" }), /api\.tokens\.set: --orange-500/);
  assert.throws(set({ "--orange-500": "image-set(x 1x)" }), TypeError);
  assert.throws(set({ "--orange-500": "\\75rl(x)" }), TypeError);
  assert.throws(set({ "--orange-500": "red; color: blue" }), TypeError);
  assert.throws(set({ "--orange-500": "x".repeat(201) }), TypeError);
});

test("an icon replacement is returned until its mod is cleared; the later mod wins", () => {
  const { registry, apis } = setup("a", "b");
  apis.a.icons.replace("plus", "M1 1h22");
  apis.b.icons.replace("plus", "M2 2h20");
  applyIcons(registry.list("icon"));
  assert.equal(iconPath("plus", "builtin"), "M2 2h20");
  assert.equal(iconPath("check", "builtin"), "builtin");
  registry.clear("b");
  applyIcons(registry.list("icon"));
  assert.equal(iconPath("plus", "builtin"), "M1 1h22");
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
  const { apis, apply } = setup("a");
  const original = en(() => modsCopy.title);
  let notified = 0;
  const stop = subscribeLanguage(() => notified++);
  try {
    const before = getMessageOverridesVersion();
    apis.a.messages.override({ en: { "modsCopy.title": "Plugins" } });
    apply();
    assert.equal(
      en(() => modsCopy.title),
      "Plugins",
    );
    assert.equal(
      de(() => modsCopy.title),
      "Mods",
    );
    assert.ok(notified > 0);
    assert.notEqual(getMessageOverridesVersion(), before);
  } finally {
    stop();
  }
  applyMessages([]);
  assert.equal(
    en(() => modsCopy.title),
    original,
  );
});

test("nested messages: the later mod wins, the earlier returns when it is cleared", () => {
  const { registry, apis, apply } = setup("a", "b");
  apis.a.messages.override({ de: { "modsCopy.page.notAvailableTitle": "A" } });
  apis.b.messages.override({ de: { "modsCopy.page.notAvailableTitle": "B" } });
  apply();
  assert.equal(
    de(() => modsCopy.page.notAvailableTitle),
    "B",
  );
  registry.clear("b");
  apply();
  assert.equal(
    de(() => modsCopy.page.notAvailableTitle),
    "A",
  );
});

test("the call refuses bad key shapes, languages and texts", () => {
  const { apis } = setup("a");
  const override = (texts) => () => apis.a.messages.override(texts);
  assert.throws(override({ en: { title: "x" } }), /api\.messages\.override: en title/);
  assert.throws(override({ en: { "modsCopy..title": "x" } }), TypeError);
  assert.throws(override({ fr: { "modsCopy.title": "x" } }), /fr/);
  assert.throws(override({ en: { "modsCopy.title": "x".repeat(2001) } }), TypeError);
  assert.throws(override({ en: { "modsCopy.title": 3 } }), TypeError);
});

test("an override waits for its copy and applies once the copy registers", () => {
  const { apis, apply, failures } = setup("a");
  apis.a.messages.override({ en: { "lateTestCopy.greeting": "Hi mod" } });
  apply();
  assert.deepEqual(failures, []);
  const late = localizedCopy(
    { greeting: "Hallo" },
    { greeting: "Hello" },
    "lateTestCopy",
  );
  assert.equal(
    en(() => late.greeting),
    "Hi mod",
  );
  assert.equal(
    de(() => late.greeting),
    "Hallo",
  );
  assert.deepEqual(failures, []);
});

test("clearing a mod drops its pending overrides too", () => {
  const { registry, apis, apply } = setup("a");
  apis.a.messages.override({ en: { "clearedTestCopy.greeting": "Hi mod" } });
  apply();
  registry.clear("a");
  apply();
  const late = localizedCopy(
    { greeting: "Hallo" },
    { greeting: "Hello" },
    "clearedTestCopy",
  );
  assert.equal(
    en(() => late.greeting),
    "Hello",
  );
});

test("an unknown path or a function message is skipped and reported once", () => {
  const { apis, apply, failures } = setup("a");
  apis.a.messages.override({
    en: { "modsCopy.nope": "x", "modsCopy.title": "T" },
    de: { "modsCopy.version": "x" },
  });
  apply();
  apply();
  assert.deepEqual(
    failures.map(([modId, message]) => [modId, message.split(" ")[1]]),
    [
      ["a", "modsCopy.version"],
      ["a", "modsCopy.nope"],
    ],
  );
  assert.equal(
    en(() => modsCopy.title),
    "T",
  );
  assert.equal(typeof de(() => modsCopy.version), "function");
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
