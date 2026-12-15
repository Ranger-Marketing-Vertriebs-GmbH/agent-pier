// mod_guide's topics: the names a web part may use, looked up instead of guessed.
// They come from dist/mod-names.json, which `npm run build` writes
// (scripts/build-mod-names.mjs): an installed AgentPier has dist/ but not web/.
import fs from "node:fs";

const NAMES_FILE = new URL("../../../dist/mod-names.json", import.meta.url);
const MAX_TEXTS = 30;

export const TOKEN_RULES =
  "Set them with api.tokens.set({ name: value }). A value is a string of at most 200 characters without ;, {, }, \\, url( or image-set(. The keyboard-layout tokens (--keyboard-inset, --visual-viewport-top, --visual-viewport-height) are refused. When two mods set the same token, the later in the owner's order wins.";
export const ICON_RULES =
  "Use a name as icon of api.sidebar.add, as name of api.ui.Icon, or replace its drawing with api.icons.replace(name, pathData) (SVG path data on a 24x24 grid, at most 4000 characters).";
export const TEXT_RULES =
  "Override a text with api.messages.override({ de: { [key]: text }, en: { [key]: text } }). Only plain texts are listed; messages with arguments cannot be overridden.";

const unavailable = () =>
  Object.assign(
    new Error(
      "The name lists are not available: this AgentPier has no dist/mod-names.json (it is written by npm run build).",
    ),
    { code: "MOD_GUIDE_TOPIC_UNAVAILABLE", status: 503 },
  );

/** Token names grouped by their first word: { accent: ["--accent", …], … }. */
export function groupTokens(tokens) {
  const groups = {};
  for (const name of tokens) {
    const group = name.slice(2).split("-")[0];
    (groups[group] ??= []).push(name);
  }
  return groups;
}

/**
 * Texts whose key, German or English text contains `query` (any case): up to 31, so a
 * caller sees whether there are more than 30.
 */
export function findTexts(texts, query) {
  const wanted = query.toLowerCase();
  const matches = [];
  for (const row of texts) {
    if (
      row.key.toLowerCase().includes(wanted) ||
      row.de.toLowerCase().includes(wanted) ||
      row.en.toLowerCase().includes(wanted)
    )
      matches.push({ key: row.key, de: row.de, en: row.en });
    if (matches.length > MAX_TEXTS) break;
  }
  return matches;
}

/** The topics over the names `load()` returns ({ tokens, icons, texts }). */
export function createGuideTopics({ load } = {}) {
  let names = null;
  const read =
    load ??
    (() => {
      try {
        return JSON.parse(fs.readFileSync(NAMES_FILE, "utf8"));
      } catch {
        return null;
      }
    });
  const current = () => {
    names ??= read();
    if (!names) throw unavailable();
    return names;
  };
  return {
    topic(topic, { query } = {}) {
      if (topic === "tokens")
        return { topic, rules: TOKEN_RULES, tokens: groupTokens(current().tokens) };
      if (topic === "icons") return { topic, rules: ICON_RULES, icons: current().icons };
      const found = findTexts(current().texts, query);
      return {
        topic,
        query,
        rules: TEXT_RULES,
        texts: found.slice(0, MAX_TEXTS),
        more: found.length > MAX_TEXTS,
      };
    },
  };
}
