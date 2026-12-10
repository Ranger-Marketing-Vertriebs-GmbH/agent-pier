// MCP header values that moved into the key vault, removed from the first-sharing
// copies (`<file>.before-sharing`, shared-profiles.js keepOriginals) of the managed
// profiles (AGENTPIER-542). Copies an earlier version took of files AgentPier wrote can
// hold those values in plain text; a copy can also hold the user's only original of
// other entries, so only a whole string value equal to a moved value changes, on the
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

/** The format of a copy of `file`, by its extension, or null (left alone). */
export function copyFormat(file) {
  if (/\.toml$/i.test(file)) return "toml";
  if (/\.jsonc?$/i.test(file)) return "json";
  return null;
}

// One forward pass per copy reads every string and comment in order, so a quote inside
// another string, a comment or a TOML multi-line string is never taken for a value's
// quote, and the cost is linear in the file's size. A string token is a value unless it
// is a key: followed by `:` in JSON, by `=` or `.` in TOML, or inside a TOML table
// header. A value changes when its contents as written equal a moved value in the form
// the format stores it (JSON and TOML basic strings escape `"` and `\`; a TOML literal
// string holds the value as it is). TOML multi-line strings never change. An
// unterminated string or comment leaves the whole copy as it is.
const latin1 = (text) => Buffer.from(text, "utf8").toString("latin1");
// Control characters other than a tab need escapes a writer may spell differently.
const hasControl = (word) =>
  [...word].some((char) => (char < " " ? char !== "\t" : char === "\x7f"));
const escapeBasic = (word) => word.replace(/["\\]/g, (char) => `\\${char}`);

/** The contents (latin1) a whole moved value has in each kind of string. */
function storedForms(words, format) {
  const basic = new Set();
  const literal = new Set();
  for (const word of words) {
    if (format === "json") basic.add(latin1(JSON.stringify(word).slice(1, -1)));
    else if (!hasControl(word)) {
      basic.add(latin1(escapeBasic(word)));
      if (!word.includes("'")) literal.add(latin1(word));
    }
  }
  return { basic, literal };
}

/** The index of the quote closing a single-line string whose contents start at `at`. */
function closingQuote(text, at, quote) {
  for (let index = at; index < text.length; index += 1) {
    const char = text[index];
    if (char === quote) return index;
    if (char === "\n") return -1;
    if (char === "\\" && quote === '"') index += 1;
  }
  return -1;
}
/** The index after the delimiter (with up to two more quotes) closing a TOML string. */
function multiLineEnd(text, at, quote) {
  const delimiter = quote.repeat(3);
  for (let index = at; index < text.length; index += 1) {
    if (text[index] === "\\" && quote === '"') index += 1;
    else if (text.startsWith(delimiter, index)) {
      let end = index + 3;
      while (end < index + 5 && text[end] === quote) end += 1;
      return end;
    }
  }
  return -1;
}
function lineEnd(text, at) {
  const end = text.indexOf("\n", at);
  return end === -1 ? text.length : end;
}
/** The index after the JSONC comment starting at `at`, `at` if none, -1 if cut off. */
function afterComment(text, at) {
  if (text.startsWith("//", at)) return lineEnd(text, at);
  if (!text.startsWith("/*", at)) return at;
  const close = text.indexOf("*/", at + 2);
  return close === -1 ? -1 : close + 2;
}
/** Whether the first character after `at` that is no blank or comment is a `:`. */
function jsonKeyFollows(text, at) {
  let index = at;
  while (index !== -1 && index < text.length) {
    const char = text[index];
    if (char === " " || char === "\t" || char === "\n" || char === "\r") index += 1;
    else if (char === "/") {
      const next = afterComment(text, index);
      if (next === index) return false;
      index = next;
    } else return char === ":";
  }
  return false;
}
function tomlKeyFollows(text, at) {
  let index = at;
  while (text[index] === " " || text[index] === "\t") index += 1;
  return text[index] === "=" || text[index] === ".";
}

/** Calls `found(start, end)` for each JSON string value to replace; false if cut off. */
function scanJson(text, forms, found) {
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === '"') {
      const close = closingQuote(text, index + 1, '"');
      if (close === -1) return false;
      if (
        forms.basic.has(text.slice(index + 1, close)) &&
        !jsonKeyFollows(text, close + 1)
      )
        found(index + 1, close);
      index = close + 1;
    } else if (char === "/") {
      const next = afterComment(text, index);
      if (next === -1) return false;
      index = next === index ? index + 1 : next;
    } else index += 1;
  }
  return true;
}

/** Calls `found(start, end)` for each TOML string value to replace; false if cut off. */
function scanToml(text, forms, found) {
  let index = text.startsWith("\xef\xbb\xbf") ? 3 : 0;
  // Open arrays and inline tables; a `[` opening a line outside them starts a header,
  // which lasts to the line's end.
  let depth = 0;
  let header = false;
  let lineStart = true;
  while (index < text.length) {
    const char = text[index];
    const first = lineStart;
    if (char === "\n") [header, lineStart] = [false, true];
    else if (char !== " " && char !== "\t" && char !== "\r") lineStart = false;
    if (char === "#") {
      index = lineEnd(text, index);
    } else if (char === '"' || char === "'") {
      if (text.startsWith(char.repeat(3), index)) {
        index = multiLineEnd(text, index + 3, char);
        if (index === -1) return false;
        continue;
      }
      const close = closingQuote(text, index + 1, char);
      if (close === -1) return false;
      const stored = char === '"' ? forms.basic : forms.literal;
      if (
        !header &&
        stored.has(text.slice(index + 1, close)) &&
        !tomlKeyFollows(text, close + 1)
      )
        found(index + 1, close);
      index = close + 1;
    } else {
      if (!header && char === "[" && first && depth === 0) header = true;
      else if (!header && (char === "[" || char === "{")) depth += 1;
      else if (!header && (char === "]" || char === "}") && depth > 0) depth -= 1;
      index += 1;
    }
  }
  return true;
}

const SCANS = { json: scanJson, toml: scanToml };

/**
 * `text` (latin1, the file's bytes) with each string value whose contents are exactly
 * one of `words` (as the format stores it) replaced by MOVED_VALUE in the same quotes.
 */
export function replaceWholeValues(text, words, format) {
  const scan = SCANS[format];
  if (!scan) return text;
  const parts = [];
  let from = 0;
  const complete = scan(text, storedForms(words, format), (start, end) => {
    parts.push(text.slice(from, start), MOVED_VALUE);
    from = end;
  });
  if (!complete || !parts.length) return text;
  parts.push(text.slice(from));
  return parts.join("");
}

/**
 * Replaces each string value equal to one of `words` in the copy `file` (of `format`,
 * copyFormat) by MOVED_VALUE, on the file's bytes (latin1 keeps every byte as it is,
 * also outside UTF-8), and writes it back atomically with its mode. True when it was
 * written; a missing copy or one without such a value is not. Throws a coded error for
 * a link (symbolic or a second hard link), a non-file, a foreign owner, a copy over the
 * configuration bound, or a failed read or write.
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
  const next = replaceWholeValues(text, words, format);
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
