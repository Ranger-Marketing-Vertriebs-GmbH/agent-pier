// UI text overrides by mods (api.messages.override): keys `<exportName>.<dotted.path>`
// such as `modsCopy.title`, per language; the later mod in the owner's order wins.
// The call checks only the key's shape and the text. Whether the key names a plain
// text message is judged when its copy registers (at once if it already has): until
// then the override waits; an unknown or non-text key is skipped and reported once
// through `fail(modId, message)`. Overrides go into the i18n module's store, which
// re-renders through the language subscription.
import { namedCatalog, setMessageOverrides, subscribeCopies } from "../i18n/index.js";

const MAX_TEXT = 2000;
const KEY = /^[A-Za-z_$][\w$]*(?:\.[\w$-]+)+$/;
const LANGUAGES = ["de", "en"];

/** Throws a TypeError naming `call` and the key for what is wrong without a catalog. */
export function checkMessages(call, texts) {
  for (const lang of Object.keys(texts))
    if (!LANGUAGES.includes(lang))
      throw new TypeError(`${call}: ${lang} is not a language (de, en)`);
  for (const lang of LANGUAGES)
    for (const [key, text] of Object.entries(texts[lang] ?? {})) {
      if (!KEY.test(key))
        throw new TypeError(`${call}: ${lang} ${key} is not a key <exportName>.<path>`);
      if (typeof text !== "string")
        throw new TypeError(`${call}: ${lang} ${key} must be a string`);
      if (text.length > MAX_TEXT)
        throw new TypeError(
          `${call}: ${lang} ${key} is longer than ${MAX_TEXT} characters`,
        );
    }
}

// "pending" while the copy is not registered, else whether it is a plain text.
function judge(key, lang) {
  const [name, ...path] = key.split(".");
  let value = namedCatalog(name)?.[lang];
  if (value === undefined) return "pending";
  for (const part of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part)) return "bad";
    value = value[part];
  }
  return typeof value === "string" ? "ok" : "bad";
}

let current = { de: new Map(), en: new Map() };
let lastItems = [];
let lastFail = () => {};
let reported = new Set();
const same = (a, b) =>
  a.size === b.size && [...a].every(([key, text]) => b.get(key) === text);

/**
 * Applies the registered message items (owner order) with the copies registered so far;
 * `fail(modId, message)` hears each refused key once. Notifies only on a change.
 */
export function applyMessages(items, fail = () => {}) {
  lastItems = items;
  lastFail = fail;
  const next = { de: new Map(), en: new Map() };
  const stillReported = new Set();
  const failures = [];
  for (const item of items)
    for (const lang of LANGUAGES)
      for (const [key, text] of Object.entries(item[lang])) {
        const verdict = judge(key, lang);
        if (verdict === "ok") next[lang].set(key, text);
        if (verdict !== "bad") continue;
        const id = `${item.modId}\n${lang}\n${key}`;
        stillReported.add(id);
        if (!reported.has(id))
          failures.push([item.modId, `${lang} ${key} is not a plain text message`]);
      }
  reported = stillReported;
  if (!same(next.de, current.de) || !same(next.en, current.en)) {
    current = next;
    setMessageOverrides(next);
  }
  for (const [modId, message] of failures) fail(modId, message);
}

// A copy of a lazily loaded page registered: judge the waiting overrides again.
subscribeCopies(() => {
  if (lastItems.length) applyMessages(lastItems, lastFail);
});
