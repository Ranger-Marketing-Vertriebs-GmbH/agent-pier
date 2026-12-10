// MCP header values that moved into the key vault, removed from the first-sharing
// copies (`<file>.before-sharing`, shared-profiles.js keepOriginals) of the managed
// profiles (AGENTPIER-542). Copies an earlier version took of files AgentPier wrote can
// hold those values in plain text; a copy can also hold the user's only original of
// other entries, so only a quoted string value equal to a moved value changes, on the
// text, without parsing and writing the file anew. The values come from the move or save
// in memory and never reach a log line or an error.
import fs from "node:fs";
import { CLI_CONFIG_MAX_BYTES, safePath } from "../extensions/mcp-config.js";
import { writePrivateText } from "../../lib/storage.js";

/** What a moved value becomes in a copy. */
export const MOVED_VALUE = "moved-to-key-vault";
/** Shorter values are too likely to match unrelated text, and stay. */
export const MIN_MOVED_LENGTH = 8;

const coded = (code) => Object.assign(new Error(code), { code });
const codeOf = (error) =>
  /^[A-Z0-9_]{1,40}$/.test(error?.code ?? "") ? error.code : "ERROR";

/** The distinct values worth replacing. */
export function movedWords(values) {
  const words = new Set(
    (values ?? []).filter(
      (value) => typeof value === "string" && value.length >= MIN_MOVED_LENGTH,
    ),
  );
  return [...words];
}

// A quoted string stands in value position when its opening quote lies outside every
// other string (scanned from the file's start in JSON, from the line's start in TOML),
// the text before it (blanks skipped) ends a key or opens an array, and the text after
// its closing quote ends the value. A key (followed by `:` in JSON, `=` in TOML), a
// string inside a longer one and a TOML table header never qualify. When in doubt, a
// value stays.
const JSON_BLANKS = new Set([" ", "\t", "\n", "\r"]);
const TOML_BLANKS = new Set([" ", "\t"]);
const FORMATS = {
  json: {
    quotes: ['"'],
    before: (text, at) =>
      [":", "[", ","].includes(lastOther(text, at, JSON_BLANKS)) &&
      !insideString(text, 0, at, false),
    after: (text, at) => [",", "}", "]"].includes(nextOther(text, at, JSON_BLANKS)),
  },
  toml: {
    quotes: ['"', "'"],
    before(text, at) {
      if (insideString(text, text.lastIndexOf("\n", at) + 1, at, true)) return false;
      const prior = lastOther(text, at, TOML_BLANKS);
      if (prior === "=" || prior === ",") return true;
      // An array opening right after `=` (a table header's `[` starts a line).
      if (prior !== "[") return false;
      const open = text.lastIndexOf("[", at - 1);
      return lastOther(text, open, TOML_BLANKS) === "=";
    },
    after: (text, at) =>
      ["", ",", "}", "]", "#", "\r", "\n"].includes(nextOther(text, at, TOML_BLANKS)),
  },
};

/** Whether `at` lies inside a string opened in `text` between `from` and `at`. */
function insideString(text, from, at, literal) {
  let quote = null;
  for (let index = from; index < at; index += 1) {
    const char = text[index];
    if (quote === '"') {
      if (char === "\\") index += 1;
      else if (char === '"') quote = null;
    } else if (quote === "'") {
      if (char === "'") quote = null;
    } else if (char === '"' || (literal && char === "'")) quote = char;
  }
  return quote !== null;
}
function lastOther(text, at, blanks) {
  let index = at - 1;
  while (index >= 0 && blanks.has(text[index])) index -= 1;
  return index >= 0 ? text[index] : "";
}
function nextOther(text, at, blanks) {
  let index = at;
  while (index < text.length && blanks.has(text[index])) index += 1;
  return index < text.length ? text[index] : "";
}

/** The format of a copy of `file`, by its extension, or null (left alone). */
export function copyFormat(file) {
  if (/\.toml$/i.test(file)) return "toml";
  if (/\.jsonc?$/i.test(file)) return "json";
  return null;
}

/**
 * `text` with each quoted string value whose contents are exactly `word` (both latin1,
 * the word's UTF-8 bytes) replaced by MOVED_VALUE in the same quotes.
 */
export function replaceWholeValues(text, word, format) {
  const rules = FORMATS[format];
  if (!rules) return text;
  let next = text;
  for (const quote of rules.quotes) {
    const quoted = `${quote}${word}${quote}`;
    let out = "";
    let from = 0;
    for (let at = next.indexOf(quoted); at !== -1; at = next.indexOf(quoted, at + 1)) {
      const end = at + quoted.length;
      if (at < from || !rules.before(next, at) || !rules.after(next, end)) continue;
      out += `${next.slice(from, at)}${quote}${MOVED_VALUE}${quote}`;
      from = end;
    }
    next = out + next.slice(from);
  }
  return next;
}

/**
 * Replaces each quoted string value equal to one of `words` in the copy `file` (of
 * `format`, copyFormat) by MOVED_VALUE, on the file's bytes (latin1 keeps every byte as
 * it is, also outside UTF-8), and writes it back atomically with its mode. True when it
 * was written; a missing copy or one without such a value is not. Throws a coded error
 * for a link (symbolic or a second hard link), a non-file, a foreign owner, a copy over
 * the configuration bound, or a failed read or write.
 */
export function cleanCopy(file, boundary, words, format) {
  try {
    safePath(file, boundary);
  } catch {
    throw coded("LINKED_PATH");
  }
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  let text, mode;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw coded("NOT_A_FILE");
    // A rename would leave the value under the other link.
    if (stat.nlink > 1) throw coded("HARD_LINKED");
    if (process.getuid && stat.uid !== process.getuid()) throw coded("FOREIGN_OWNER");
    if (stat.size > CLI_CONFIG_MAX_BYTES) throw coded("TOO_LARGE");
    mode = stat.mode & 0o777;
    text = fs.readFileSync(fd).toString("latin1");
  } finally {
    fs.closeSync(fd);
  }
  let next = text;
  for (const word of words)
    next = replaceWholeValues(next, Buffer.from(word, "utf8").toString("latin1"), format);
  if (next === text) return false;
  writePrivateText(file, Buffer.from(next, "latin1"), mode, { durable: true });
  return true;
}

/**
 * Cleans the copies of every document `locations` names (`{ boundary, files }` per
 * managed profile). A copy that cannot be cleaned is skipped with a warning naming a
 * code only. Never throws.
 */
export function cleanCopies(locations, values, log) {
  const words = movedWords(values);
  if (!words.length) return;
  for (const { boundary, files } of locations)
    for (const file of files) {
      const format = copyFormat(file);
      if (!format) continue;
      try {
        cleanCopy(`${file}.before-sharing`, boundary, words, format);
      } catch (error) {
        log.warn(`A first-sharing copy could not be cleaned (${codeOf(error)}).`);
      }
    }
}
