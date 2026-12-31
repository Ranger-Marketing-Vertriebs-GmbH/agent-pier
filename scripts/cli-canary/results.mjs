// Reads the result files of the checks as hostile data: of what they say, only names
// found in our own lists and test files are kept.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { terminalTexts } from "../../tests/canary/terminal-texts.js";
import { RESULT_BYTES, isResult } from "./result-schema.mjs";
import { target } from "./targets.mjs";
import { titleMatcher } from "./titles.mjs";

const checkout = fileURLToPath(new URL("../..", import.meta.url));

export const hash = (value) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);
export const listedFiles = (cli) => new Set(target(cli).files.map(({ file }) => file));
export const listedTexts = (cli) => new Set(terminalTexts[cli].map(({ text }) => text));

// A title may be printed when the listed file has a test of that name, every part of
// `a > b` for itself, and it cannot leave a code span.
const printable = /^[^`\p{Cc}\p{Cf}\u2028\u2029]{1,200}$/u;

/** Whether a title of the listed `file` may be printed; reads each file once. */
export function knownTitles(root = checkout) {
  const matchers = new Map();
  return (file, title) => {
    if (!printable.test(title)) return false;
    if (!matchers.has(file))
      matchers.set(file, titleMatcher(fs.readFileSync(path.join(root, file), "utf8")));
    return title.split(" > ").every(matchers.get(file));
  };
}

/**
 * The content of one result file, or null when it is not what check.mjs writes. Names
 * that are not in our lists are dropped and counted; a failure of a listed file keeps
 * its file, and of a title that is not known there only a short hash.
 */
export function readResult(text, { root } = {}) {
  if (Buffer.byteLength(text) > RESULT_BYTES) return null;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isResult(value)) return null;
  const files = listedFiles(value.cli);
  const texts = listedTexts(value.cli);
  const known = knownTitles(root);
  let dropped = 0;
  const keep = (names, listed) =>
    names.filter((name) => listed.has(name) || (dropped++, false));
  const failures = value.failures.flatMap(({ file, test, minVersion }) => {
    if (!files.has(file)) {
      dropped++;
      return [];
    }
    if (test === null || known(file, test))
      return [{ file, test, unknown: false, minVersion }];
    dropped++;
    return [{ file, test: null, unknown: true, hash: hash(test), minVersion }];
  });
  const missingTexts = keep(value.missingTexts, texts);
  const flaky = keep(value.flaky, files);
  const unchecked = [...new Set(keep(value.unchecked, files))];
  return { ...value, failures, missingTexts, flaky, unchecked, dropped };
}

/**
 * The results in the `*.json` files below `folder`. A job can write anything into its
 * artifact, so a result counts only under the name of its CLI and system (that of the
 * artifact's folder, or of the file when it lies in `folder` itself), and only when it
 * is the one result for them. Links are not followed: the files are unpacked from
 * artifacts.
 */
export function readResults(folder, options) {
  const delivered = new Map();
  const misplaced = [];
  let rejected = 0;
  const walk = (at, depth, artifact) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const file = path.join(at, entry.name);
      if (entry.isDirectory() && depth < 3) walk(file, depth + 1, artifact ?? entry.name);
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const result =
        fs.statSync(file).size <= RESULT_BYTES
          ? readResult(fs.readFileSync(file, "utf8"), options)
          : null;
      if (!result) {
        rejected++;
        continue;
      }
      const { cli, system } = result;
      const key = `${cli}-${system}`;
      if (![`canary-${key}`, key].includes(artifact ?? entry.name.slice(0, -5)))
        misplaced.push({ cli, system });
      else delivered.set(key, [...(delivered.get(key) ?? []), result]);
    }
  };
  // No artifact at all: every check job failed before it wrote one.
  if (fs.existsSync(folder)) walk(folder, 0);
  const all = [...delivered.values()];
  return {
    results: all.filter((own) => own.length === 1).map(([result]) => result),
    rejected,
    misplaced,
    repeated: all
      .filter((own) => own.length > 1)
      .map(([{ cli, system }, ...others]) => ({ cli, system, files: others.length + 1 })),
  };
}
