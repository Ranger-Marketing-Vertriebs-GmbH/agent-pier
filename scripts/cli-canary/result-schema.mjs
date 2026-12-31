// The result file of one check: check.mjs writes it, the report reads it from jobs that
// ran third-party code. Its shape is said here and nowhere else.
import { CLIS, SYSTEMS, target } from "./targets.mjs";

export const SCHEMA = 1;
export const STATUSES = ["passed", "failed", "error"];
/** `start`: the installed release does not run at all. */
export const STAGES = ["install", "start", "prerequisites", "tests"];
export const MINIMUM_STATES = ["passed", "failed", "unknown"];
export const RESULT_BYTES = 256 * 1024;
// Far above what the check can find; more is not its file.
export const LIMITS = { failures: 200, missingTexts: 100, flaky: 100, unchecked: 100 };

const release = /^\d+\.\d+\.\d+$/;
export const isRelease = (value) =>
  typeof value === "string" && value.length <= 32 && release.test(value);

/** Whether release `a` is newer than release `b`. */
export function isNewer(a, b) {
  const [left, right] = [a, b].map((one) => one.split(".").map(BigInt));
  const at = left.findIndex((part, index) => part !== right[index]);
  return at >= 0 && left[at] > right[at];
}

export const hasKeys = (value, keys) =>
  Boolean(value) &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join() === [...keys].sort().join();
export const isList = (value, limit, item) =>
  Array.isArray(value) && value.length <= limit && value.every(item);
export const isString = (value) => typeof value === "string";

/** Whether the check said something about the CLI. */
export const wasChecked = (result) => Boolean(result) && result.status !== "error";

const keys = [
  ...["schema", "cli", "version", "system", "minVersion", "status", "stage"],
  ...Object.keys(LIMITS),
];
const isFailure = (value) =>
  hasKeys(value, ["file", "test", "minVersion"]) &&
  isString(value.file) &&
  (value.test === null || isString(value.test)) &&
  MINIMUM_STATES.includes(value.minVersion);

// `passed` only after the tests and without findings, `failed` after the tests with
// findings or for a release that does not start, `error` without findings. Files the
// time did not suffice for are named beside findings only.
function consistent({ status, stage, failures, missingTexts, unchecked }) {
  const found = failures.length || missingTexts.length;
  if (unchecked.length && (status !== "failed" || stage !== "tests")) return false;
  if (status === "error") return !found;
  if (status === "passed") return stage === "tests" && !found;
  if (stage === "start") return failures.length === 0;
  return stage === "tests" && found > 0;
}

export function isResult(value) {
  if (!hasKeys(value, keys) || value.schema !== SCHEMA) return false;
  const { cli, version, system, status, stage } = value;
  return (
    CLIS.includes(cli) &&
    SYSTEMS.includes(system) &&
    isRelease(version) &&
    value.minVersion === target(cli).minVersion &&
    STATUSES.includes(status) &&
    STAGES.includes(stage) &&
    isList(value.failures, LIMITS.failures, isFailure) &&
    isList(value.missingTexts, LIMITS.missingTexts, isString) &&
    isList(value.flaky, LIMITS.flaky, isString) &&
    isList(value.unchecked, LIMITS.unchecked, isString) &&
    consistent(value)
  );
}
