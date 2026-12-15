import test from "node:test";
import assert from "node:assert/strict";
import { modNames, plainTexts } from "../../scripts/build-mod-names.mjs";
import {
  createGuideTopics,
  findTexts,
  groupTokens,
} from "../../server/features/mods/mod-guide-topics.js";
import { tokenNames } from "../../web/lib/mods/token-names.js";
import { iconPaths } from "../../web/components/icon-paths.js";

test("mod names: tokens, icons and the plain texts of the web catalogs", async () => {
  const names = await modNames();
  assert.deepEqual(names.tokens, [...tokenNames]);
  assert.deepEqual(names.icons, Object.keys(iconPaths));
  const title = names.texts.find((row) => row.key === "modsCopy.title");
  assert.equal(typeof title.de, "string");
  assert.equal(typeof title.en, "string");
  assert.ok(names.texts.length > 1000);
  for (const row of names.texts) {
    assert.match(row.key, /^[A-Za-z_$][\w$]*(?:\.[\w$-]+)+$/);
    assert.equal(typeof row.de, "string");
  }
});

test("mod names: only texts that are strings in both languages", () => {
  const rows = plainTexts([
    [
      "xCopy",
      {
        de: { a: "A", b: () => "B", c: { d: "D" }, e: "only de" },
        en: { a: "A en", b: () => "B", c: { d: "D en" } },
      },
    ],
  ]);
  assert.deepEqual(rows, [
    { key: "xCopy.a", de: "A", en: "A en" },
    { key: "xCopy.c.d", de: "D", en: "D en" },
  ]);
});

test("guide topics: tokens grouped, icons listed, texts found by key or text", () => {
  const texts = Array.from({ length: 40 }, (_, index) => ({
    key: `aCopy.item${index}`,
    de: `Eintrag ${index}`,
    en: `Entry ${index}`,
  }));
  texts.push({ key: "modsCopy.title", de: "Mods", en: "Mods" });
  const topics = createGuideTopics({
    load: () => ({
      tokens: ["--accent", "--accent-soft", "--space-2"],
      icons: ["star"],
      texts,
    }),
  });
  const tokens = topics.topic("tokens");
  assert.deepEqual(tokens.tokens, {
    accent: ["--accent", "--accent-soft"],
    space: ["--space-2"],
  });
  assert.match(tokens.rules, /200 characters/);
  assert.deepEqual(topics.topic("icons").icons, ["star"]);
  assert.deepEqual(topics.topic("texts", { query: "MODSCOPY" }).texts, [
    { key: "modsCopy.title", de: "Mods", en: "Mods" },
  ]);
  assert.equal(findTexts(texts, "eintrag 1").length, 11);
  const many = topics.topic("texts", { query: "entry" });
  assert.equal(many.texts.length, 30);
  assert.equal(many.more, true);
  assert.deepEqual(groupTokens([]), {});
  // Exactly 30 matches: nothing more.
  const thirty = createGuideTopics({ load: () => ({ texts: texts.slice(0, 30) }) });
  const exact = thirty.topic("texts", { query: "entry" });
  assert.equal(exact.texts.length, 30);
  assert.equal(exact.more, false);
});

test("guide topics: without the names file the topics say so", () => {
  const topics = createGuideTopics({ load: () => null });
  assert.throws(() => topics.topic("icons"), {
    code: "MOD_GUIDE_TOPIC_UNAVAILABLE",
    status: 503,
  });
});
