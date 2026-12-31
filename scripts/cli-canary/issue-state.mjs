// What an issue keeps in its hidden state: per system a record of its findings, to
// compare them with the next run and to show them when that run cannot check it.
import { readState } from "../ci-advisory-report.mjs";
import {
  LIMITS,
  MINIMUM_STATES,
  hasKeys,
  isList,
  isRelease,
  isString,
} from "./result-schema.mjs";
import { hash, knownTitles, listedFiles, listedTexts } from "./results.mjs";
import { SYSTEMS, target } from "./targets.mjs";

/** The most tests and texts a record shows. */
export const SHOWN = 30;
// One hash per finding of the one result of a system.
const keyLimit = LIMITS.failures + LIMITS.missingTexts + 1;

export const failureKey = ({ file, test, hash: title }) =>
  JSON.stringify([file, test, title]);

// One row per named test, and one per file for the tests whose titles are not known:
// [file, title or null, number of unknown tests (0: named), [[minVersion state, n]]].
function rowsOf(failures) {
  const rows = new Map();
  for (const { file, test, unknown, hash: title, minVersion } of failures) {
    const key = JSON.stringify([file, test, unknown]);
    if (!rows.has(key))
      rows.set(key, { file, test, titles: new Set(), states: new Map() });
    const row = rows.get(key);
    if (unknown) row.titles.add(title);
    row.states.set(minVersion, (row.states.get(minVersion) ?? 0) + 1);
  }
  return [...rows.values()].map(({ file, test, titles, states }) => [
    file,
    test,
    titles.size,
    [...states],
  ]);
}

/** `record` showing at most `limit` tests; the keys of all findings stay. */
export const clip = (record, limit) =>
  record && {
    ...record,
    rows: record.rows.slice(0, limit),
    more: record.more + Math.max(0, record.rows.length - limit),
  };

/**
 * The record of one checked result, null when it found nothing. `previous` is the one
 * before: which files the time suffices for differs from run to run, so what it had
 * found with this version stays among the keys until a run reaches every file.
 */
export function recordOf(result, run, previous = null) {
  const { cli, version, status, stage, failures, missingTexts, unchecked } = result;
  if (status !== "failed") return null;
  const start = stage === "start";
  const keys = [
    ...failures.map(failureKey),
    ...missingTexts.map((text) => JSON.stringify(["text", text])),
    ...(start ? ["start"] : []),
  ];
  const own = (keys.length ? keys : ["unnamed"]).map(hash);
  const kept = unchecked.length && previous?.version === version ? previous.keys : [];
  const record = {
    version,
    minVersion: target(cli).minVersion,
    run,
    start,
    keys: [...new Set([...own, ...kept])].slice(0, keyLimit).sort(),
    rows: rowsOf(failures),
    more: 0,
    texts: missingTexts.slice(0, SHOWN),
    unchecked: unchecked.length,
  };
  return clip(record, SHOWN);
}

export const encodeState = (state) =>
  Buffer.from(JSON.stringify(state)).toString("base64");

const count = (value) => Number.isInteger(value) && value >= 0 && value <= 1000;

/** Whether a record read back from an issue is one we wrote. */
function isRecord(record, cli) {
  const keys = [
    ...["version", "minVersion", "run", "start", "keys", "rows", "more", "texts"],
    "unchecked",
  ];
  if (!hasKeys(record, keys)) return false;
  const files = listedFiles(cli);
  const texts = listedTexts(cli);
  const known = knownTitles();
  const isRow = (row) => {
    if (!Array.isArray(row) || row.length !== 4) return false;
    const [file, test, unknown, seen] = row;
    return (
      files.has(file) &&
      (test === null || (isString(test) && known(file, test))) &&
      count(unknown) &&
      isList(
        seen,
        MINIMUM_STATES.length,
        (pair) => MINIMUM_STATES.includes(pair?.[0]) && count(pair[1]),
      )
    );
  };
  return (
    isRelease(record.version) &&
    isRelease(record.minVersion) &&
    isString(record.run) &&
    /^\d{0,20}$/.test(record.run) &&
    typeof record.start === "boolean" &&
    isList(record.keys, keyLimit, (key) => /^[0-9a-f]{16}$/.test(key)) &&
    isList(record.rows, SHOWN, isRow) &&
    count(record.more) &&
    count(record.unchecked) &&
    isList(record.texts, SHOWN, (text) => texts.has(text))
  );
}

/**
 * The state of our own issue; people with write access can edit it. Null when there is
 * none to read; `damaged` when a record of it is not one we wrote.
 */
export function trustedState(body, cli) {
  const { version, systems } = readState(body);
  if (!isRelease(version)) return null;
  let damaged = !systems || typeof systems !== "object";
  const records = SYSTEMS.map((system) => {
    const record = systems?.[system] ?? null;
    if (record === null || isRecord(record, cli)) return [system, record];
    damaged = true;
    return [system, null];
  });
  return { version, damaged, systems: Object.fromEntries(records) };
}
