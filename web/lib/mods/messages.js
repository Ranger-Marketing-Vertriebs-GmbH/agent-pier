// UI text overrides by mods (api.messages.override): keys `<exportName>.<dotted.path>`
// such as `modsCopy.title`, per language. Only plain-string catalog messages can be
// overridden; the later mod in the owner's order wins. The overrides are pushed into
// the i18n module's store, which re-renders through the language subscription.
import { namedCatalog, setMessageOverrides } from "../i18n/index.js";

const MAX_TEXT = 2000;

function catalogText(key, lang) {
  const [name, ...path] = key.split(".");
  let value = namedCatalog(name)?.[lang];
  if (!path.length) return undefined;
  for (const part of path) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part))
      return undefined;
    value = value[part];
  }
  return value;
}

/** Throws a TypeError naming `call` and the key when an override is refused. */
export function checkMessages(call, lang, texts) {
  for (const [key, text] of Object.entries(texts)) {
    if (typeof catalogText(key, lang) !== "string")
      throw new TypeError(`${call}: ${lang} ${key} is not a plain text message`);
    if (typeof text !== "string")
      throw new TypeError(`${call}: ${lang} ${key} must be a string`);
    if (text.length > MAX_TEXT)
      throw new TypeError(
        `${call}: ${lang} ${key} is longer than ${MAX_TEXT} characters`,
      );
  }
}

let current = { de: new Map(), en: new Map() };
const same = (a, b) =>
  a.size === b.size && [...a].every(([key, text]) => b.get(key) === text);

/** Applies the registered message items (owner order); notifies only on a change. */
export function applyMessages(items) {
  const next = { de: new Map(), en: new Map() };
  for (const item of items)
    for (const lang of ["de", "en"])
      for (const [key, text] of Object.entries(item[lang])) next[lang].set(key, text);
  if (same(next.de, current.de) && same(next.en, current.en)) return;
  current = next;
  setMessageOverrides(next);
}
