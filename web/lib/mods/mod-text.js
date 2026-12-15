// A text a mod registered: a string, or `{ de, en }` as the registry stores it.

/** The text of `value` in `language`, falling back to English, then any text. */
export function modText(value, language) {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  return value[language] ?? value.en ?? Object.values(value).find(Boolean) ?? "";
}
