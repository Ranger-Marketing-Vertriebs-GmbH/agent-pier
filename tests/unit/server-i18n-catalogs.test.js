import test from "node:test";
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { placeholderArgs, renderSingular } from "../../scripts/i18n-translation-lock.mjs";
import { serverCatalogs } from "../../server/lib/i18n/catalogs.js";
import {
  createMessageIndex,
  messageEntries,
  resolveMessage,
} from "../../server/lib/i18n/message-keys.js";

const base = new URL("../../server/lib/i18n/", import.meta.url);
// Operator script output is terminal-only and has no browser translation.
const terminalOnly = new Set(["scripts.js"]);

// Placeholder arguments never satisfy `count === 1`: each argument is also rendered as
// 1, and the singular texts must render and keep the other arguments in both languages.
function compareSingular(german, english, path, exact = false) {
  const args = placeholderArgs(german.length);
  for (let index = 0; index < args.length; index++) {
    const expected = renderSingular(german, index);
    if (expected === undefined) continue;
    const actual = renderSingular(english, index);
    const where = `${path} with ${args[index]}=1`;
    assert.equal(typeof actual, "string", where);
    if (exact) assert.equal(actual, expected, where);
    for (const arg of args.filter((_, i) => i !== index))
      assert.equal(actual.includes(arg), expected.includes(arg), `${where}: ${arg}`);
  }
}
function compare(german, english, path) {
  assert.equal(typeof english, typeof german, path);
  if (typeof german === "function") {
    assert.equal(english.length, german.length, `${path} arguments`);
    const args = placeholderArgs(german.length);
    const expected = german(...args);
    const actual = english(...args);
    assert.equal(typeof actual, "string", path);
    for (const arg of args)
      assert.equal(actual.includes(arg), expected.includes(arg), `${path}: ${arg}`);
    compareSingular(german, english, path);
  } else if (german && typeof german === "object") {
    assert.deepEqual(Object.keys(english).sort(), Object.keys(german).sort(), path);
    for (const key of Object.keys(german))
      compare(german[key], english[key], `${path}.${key}`);
  } else assert.ok(english.length > 0, path);
}

test("server messages have matching German and English catalogs", async () => {
  const files = (await readdir(new URL("de/", base)))
    .filter((name) => name.endsWith(".js") && !terminalOnly.has(name))
    .sort();
  assert.deepEqual(
    (await readdir(new URL("en/", base)))
      .filter((name) => !terminalOnly.has(name))
      .sort(),
    files,
  );
  const published = new Set(Object.values(serverCatalogs.de));
  for (const file of files) {
    const de = await import(new URL(`de/${file}`, base));
    const en = await import(new URL(`en/${file}`, base));
    compare(de, en, file);
    for (const [name, catalog] of Object.entries(de))
      assert.ok(published.has(catalog), `${file} ${name} has stable browser keys`);
  }
  compare(serverCatalogs.de, serverCatalogs.en, "serverCatalogs");
  assert.equal(Object.hasOwn(serverCatalogs.de, "scripts"), false);
});

test("operator script output has matching German and English catalogs", async () => {
  const de = await import(new URL("de/scripts.js", base));
  const en = await import(new URL("en/scripts.js", base));
  // serverListeningNetwork takes a URL list; every other argument is text.
  const { serverListeningNetwork: deList, ...deRest } = de.scripts;
  const { serverListeningNetwork: enList, ...enRest } = en.scripts;
  compare(deRest, enRest, "scripts.js");
  assert.match(enList(["http://a:1", "http://b:2"]), /http:\/\/a:1\n {2}http:\/\/b:2/);
  assert.match(deList(["http://a:1"]), /http:\/\/a:1/);
});

test("operator scripts speak English unless the locale is German", async () => {
  const { scriptLanguage, scriptMessagesFor } = await import(new URL("scripts.js", base));
  const { scripts: english } = await import(new URL("en/scripts.js", base));
  const { scripts: german } = await import(new URL("de/scripts.js", base));
  assert.equal(scriptLanguage({}), "en");
  assert.equal(scriptLanguage({ LANG: "C.UTF-8" }), "en");
  assert.equal(scriptLanguage({ LANG: "en_US.UTF-8" }), "en");
  assert.equal(scriptLanguage({ LANG: "de_DE.UTF-8" }), "de");
  assert.equal(scriptLanguage({ LANG: "de_DE.UTF-8", LC_ALL: "C" }), "en");
  assert.equal(scriptLanguage({ LANG: "en_US.UTF-8", LC_MESSAGES: "de_AT" }), "de");
  assert.equal(
    scriptLanguage({ LANG: "en_US.UTF-8", AGENTPIER_SCRIPT_LANGUAGE: "de" }),
    "de",
  );
  assert.equal(
    scriptLanguage({ LANG: "de_DE.UTF-8", AGENTPIER_SCRIPT_LANGUAGE: "en" }),
    "en",
  );
  assert.equal(scriptMessagesFor({}), english);
  assert.equal(scriptMessagesFor({ LANG: "de_DE.UTF-8" }), german);
  assert.match(
    english.remoteAccessConfigured("https://h", "agentpier service install"),
    /^Remote access configured: https:\/\/h/,
  );
});

test("identical German messages keep identical English translations", () => {
  const english = new Map(messageEntries(serverCatalogs.en));
  const seen = new Map();
  for (const [key, text] of messageEntries(serverCatalogs.de)) {
    if (typeof text !== "string") continue;
    if (seen.has(text))
      assert.equal(
        english.get(key),
        english.get(seen.get(text)),
        `${key} vs ${seen.get(text)}`,
      );
    else seen.set(text, key);
  }
});

// Every truthy and falsy argument variant must trace back, so a template with a
// conditional branch fails here instead of silently losing its message key.
function argumentVariants(length) {
  const filled = Array.from({ length }, (_, i) => `Arg${i}`);
  if (!length) return [filled];
  return [
    filled,
    filled.map(() => ""),
    ...filled.map((_, index) => filled.map((arg, i) => (i === index ? "" : arg))),
  ];
}

test("every German server message traces back to a key that resolves in English", () => {
  const identify = createMessageIndex(serverCatalogs.de);
  for (const [key, message] of messageEntries(serverCatalogs.de)) {
    for (const args of typeof message === "function"
      ? argumentVariants(message.length)
      : [[]]) {
      const text = typeof message === "function" ? message(...args) : message;
      if (!text.trim()) continue;
      const found = identify(text);
      assert.ok(found, `${key}(${JSON.stringify(args)})`);
      assert.equal(
        resolveMessage(serverCatalogs.en, found.key, found.args),
        resolveMessage(serverCatalogs.en, key, args),
        `${key}(${JSON.stringify(args)})`,
      );
    }
  }
});

test("long text skips template matching", () => {
  const identify = createMessageIndex(serverCatalogs.de);
  const toolName = "x".repeat(2100);
  assert.equal(identify(serverCatalogs.de.accounts.cliNotInstalled(toolName)), null);
  assert.deepEqual(identify(serverCatalogs.de.accounts.cliNotInstalled("Codex")), {
    key: "accounts.cliNotInstalled",
    args: ["Codex"],
  });
});

test("the network-access error names the current settings path in both languages", async () => {
  const { http: de } = await import("../../server/lib/i18n/de/http.js");
  const { http: en } = await import("../../server/lib/i18n/en/http.js");
  const { operationsCopy: webDe } = await import("../../web/lib/i18n/de/operations.js");
  const { operationsCopy: webEn } = await import("../../web/lib/i18n/en/operations.js");
  for (const [message, web] of [
    [de.networkHostNotAllowed, webDe],
    [en.networkHostNotAllowed, webEn],
  ])
    assert.ok(message.includes(`${web.title} › ${web.groups.remote}`), message);
});
