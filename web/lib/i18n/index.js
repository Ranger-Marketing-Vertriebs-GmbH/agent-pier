const preferenceKey = "agentpier-language";
const listeners = new Set();
export let language = "de";
export let locale = "de-DE";

export function detectLanguage(saved, languages = []) {
  if (saved === "de" || saved === "en") return saved;
  for (const candidate of languages) {
    const base = String(candidate).toLowerCase().split("-")[0];
    if (base === "de" || base === "en") return base;
  }
  // Keep non-browser consumers deterministic; browsers default to English.
  return languages.length ? "en" : "de";
}
function browserStorage() {
  try {
    return globalThis.window?.localStorage;
  } catch {
    return undefined;
  }
}
export function setLanguage(next, options = {}) {
  if (next !== "de" && next !== "en") throw new Error("Unsupported language");
  const storage = options.storage ?? browserStorage();
  if (options.persist !== false) {
    try {
      storage?.setItem(preferenceKey, next);
    } catch {
      // A restricted browser can still change language for this visit.
    }
  }
  const document = options.document ?? globalThis.document;
  if (document?.documentElement) {
    document.documentElement.lang = next;
    document.title =
      next === "de"
        ? "AgentPier — Dein Terminal. Überall."
        : "AgentPier — Your terminal. Anywhere.";
    document
      .querySelector?.('meta[name="description"]')
      ?.setAttribute(
        "content",
        next === "de"
          ? "Dein persönlicher Arbeitsbereich für Codex, Claude Code und OpenCode."
          : "Your personal workspace for Codex, Claude Code, and OpenCode.",
      );
  }
  if (next === language) return;
  language = next;
  locale = next === "de" ? "de-DE" : "en-US";
  for (const listener of listeners) listener();
}
export function subscribeLanguage(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function getLanguage() {
  return language;
}
/**
 * Runs `read` with the catalogs answering in `lang`, without telling subscribers: the
 * ⌘K search reads every label in German and English so both stay searchable. `read`
 * must be synchronous; the previous language is restored afterwards.
 */
export function withLanguage(lang, read) {
  if (lang !== "de" && lang !== "en") throw new Error("Unsupported language");
  const previous = [language, locale];
  language = lang;
  locale = lang === "de" ? "de-DE" : "en-US";
  try {
    return read();
  } finally {
    [language, locale] = previous;
  }
}
export function initializeLanguage(browser = globalThis.window) {
  if (!browser) return () => {};
  let saved;
  try {
    saved = browser.localStorage?.getItem(preferenceKey);
  } catch {
    // Language detection remains available without storage access.
  }
  const languages = browser.navigator.languages?.length
    ? browser.navigator.languages
    : [browser.navigator.language || "en"];
  setLanguage(detectLanguage(saved, languages), {
    persist: false,
    document: browser.document,
  });
  const changed = (event) => {
    if (event.key !== preferenceKey && event.key !== null) return;
    setLanguage(detectLanguage(event.newValue, languages), {
      persist: false,
      document: browser.document,
    });
  };
  browser.addEventListener("storage", changed);
  return () => browser.removeEventListener("storage", changed);
}

// Stable catalog references let non-React helpers resolve the current language too.
// Components subscribe at App/LoginGate so switching preserves their local state.
// `name` is the export name (`modsCopy`): named copies are listed for mods, whose
// text overrides (keys `<name>.<dotted.path>`, per language) win over the catalogs.
const namedCopies = new Map();
const copyNames = new WeakMap();
const copyListeners = new Set();
let overrides = { de: new Map(), en: new Map() };
let overridesVersion = 0;

function copyOf(german, english, key) {
  const nested = new Map();
  return new Proxy(
    { ...german },
    {
      get(target, property) {
        const current = language === "en" ? english : target;
        const value = current[property];
        const named = key && typeof property === "string";
        if (value && typeof value === "object") {
          if (!nested.has(property)) {
            const path = named ? `${key}.${property}` : null;
            nested.set(property, copyOf(target[property], english[property], path));
          }
          return nested.get(property);
        }
        // Hot path: build the key only while the current language has overrides.
        const languageOverrides = overrides[language];
        if (named && languageOverrides.size && typeof value === "string") {
          const path = `${key}.${property}`;
          if (languageOverrides.has(path)) return languageOverrides.get(path);
        }
        return value;
      },
    },
  );
}
export function localizedCopy(german, english, name) {
  const copy = copyOf(german, english, name);
  if (name) {
    namedCopies.set(name, { de: german, en: english });
    copyNames.set(copy, name);
    for (const listener of copyListeners) listener(name);
  }
  return copy;
}
/** The export name a copy was registered under, or undefined. */
export function copyName(copy) {
  return copyNames.get(copy);
}
/** Calls `listener(name)` whenever a named copy registers (a lazy page loaded). */
export function subscribeCopies(listener) {
  copyListeners.add(listener);
  return () => copyListeners.delete(listener);
}
/** The raw catalogs `{ de, en }` of a named copy, or undefined. */
export function namedCatalog(name) {
  return namedCopies.get(name);
}
/**
 * Replaces the text overrides (`{ de: Map, en: Map }` of key → text) and re-renders
 * through the language subscription. web/lib/mods/messages.js is the only writer.
 */
export function setMessageOverrides(next) {
  overrides = { de: new Map(next.de), en: new Map(next.en) };
  overridesVersion += 1;
  for (const listener of listeners) listener();
}
export function getMessageOverridesVersion() {
  return overridesVersion;
}
export function formatTimestamp(value) {
  return new Date(value).toLocaleString(locale);
}
// A message's time: the clock time today, date and time on any other day.
export function formatMessageTime(value, now = new Date()) {
  const date = new Date(value);
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
}
// A chat message's time beside its speaker: the clock time today; weekday, day, month
// and time on an earlier day this year; the year too in any other year.
export function formatChatTime(value, now = new Date()) {
  const date = new Date(value);
  const clock = { hour: "2-digit", minute: "2-digit" };
  if (date.toDateString() === now.toDateString())
    return new Intl.DateTimeFormat(locale, clock).format(date);
  // German reads 26.10.; English spells the month, as a bare 10/26 is ambiguous.
  const month = language === "de" ? "2-digit" : "short";
  const day = {
    weekday: "short",
    day: language === "de" ? "2-digit" : "numeric",
    month,
    ...clock,
  };
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(
    locale,
    sameYear ? day : { ...day, year: "numeric" },
  ).format(date);
}
// The full date and time, for a tooltip.
export function formatChatTimeTitle(value) {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "full",
    timeStyle: "short",
  }).format(new Date(value));
}
export function formatNumber(value, options) {
  return new Intl.NumberFormat(locale, options).format(value);
}
export function normalizeSearch(value) {
  return String(value || "").toLocaleLowerCase(language);
}
