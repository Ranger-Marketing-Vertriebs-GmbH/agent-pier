// Whether one test file passed against a CLI, from the lines of reporter.mjs and
// file-watch.mjs. A file
// passes only when its tests ran: a skip nobody allowed, no passed test, an early end
// or a non-zero exit is a failure, or a CLI that is no longer found would look healthy.

const title = ({ path }) => path.join(" > ");
const unique = (list) => [...new Set(list)];

// The skip reasons of the listed tests for a missing CLI name it by its command or name.
const missing = /^(claude|codex|opencode)(?: code| cli| 2)? is not installed$/i;
const namesAnotherCli = (reason, cli) => {
  const named = missing.exec(reason ?? "")?.[1].toLowerCase();
  return Boolean(named) && named !== cli;
};

/**
 * `failed` holds the titles (`parent > child`) of the tests that failed or were skipped
 * without permission; it is empty when `ok` is false for a reason no title fits.
 * `exitCode` is null for a file ended by a signal or its time limit.
 */
export function fileVerdict({ events, exitCode, file, cli, system, allowedSkips }) {
  const allowed = (event) =>
    namesAnotherCli(event.reason, cli) ||
    allowedSkips.some(
      (skip) =>
        skip.file === file &&
        skip.systems.includes(system) &&
        [title(event), event.path.at(-1)].includes(skip.test),
    );
  const failed = events.filter(
    (event) =>
      event.result === "failed" || (event.result === "skipped" && !allowed(event)),
  );
  const ok =
    failed.length === 0 &&
    exitCode === 0 &&
    events.some((event) => event.end) &&
    events.some((event) => event.loaded) &&
    passedTests(events).length > 0;
  return { ok, failed: unique(failed.map(title)) };
}

/** The titles of the tests that ran and passed; a group alone is no test. */
export const passedTests = (events) =>
  unique(events.filter((e) => e.result === "passed" && !e.suite).map(title));
