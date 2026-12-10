// MCP header values that moved into the key vault, removed from the first-sharing
// copies (`<file>.before-sharing`, shared-profiles.js keepOriginals) of the managed
// profiles (AGENTPIER-542). Copies an earlier version took of files AgentPier wrote can
// hold those values in plain text; a copy can also hold the user's only original of
// other entries, so nothing else in it changes. The values come from the move or save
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

/** The distinct values worth replacing, longest first (a value inside another goes with it). */
export function movedWords(values) {
  const words = new Set(
    (values ?? []).filter(
      (value) => typeof value === "string" && value.length >= MIN_MOVED_LENGTH,
    ),
  );
  return [...words].sort((a, b) => b.length - a.length);
}

/**
 * Replaces each exact occurrence of `words` in the copy `file` by MOVED_VALUE, on the
 * file's bytes (latin1 keeps every byte as it is, also outside UTF-8), and writes it
 * back atomically with its mode. True when it was written; a missing copy or one
 * without a value is not. Throws a coded error for a link, a non-file, a foreign owner,
 * a copy over the configuration bound, or a failed read or write.
 */
export function cleanCopy(file, boundary, words) {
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
    if (process.getuid && stat.uid !== process.getuid()) throw coded("FOREIGN_OWNER");
    if (stat.size > CLI_CONFIG_MAX_BYTES) throw coded("TOO_LARGE");
    mode = stat.mode & 0o777;
    text = fs.readFileSync(fd).toString("latin1");
  } finally {
    fs.closeSync(fd);
  }
  let next = text;
  for (const word of words)
    next = next.split(Buffer.from(word, "utf8").toString("latin1")).join(MOVED_VALUE);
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
    for (const file of files)
      try {
        cleanCopy(`${file}.before-sharing`, boundary, words);
      } catch (error) {
        log.warn(`A first-sharing copy could not be cleaned (${codeOf(error)}).`);
      }
}
