// node:test reporter for one test file (check.mjs): a JSON line per finished test with
// its parents' titles, and `end` once the file itself has reported all its tests. A file
// that calls process.exit() or dies in between gives no `end`, whatever its exit code.
// verdict.mjs reads the lines.
import path from "node:path";

const flagged = (value) => (value ?? false) !== false;
const line = (value) => `${JSON.stringify(value)}\n`;

export default async function* canaryEvents(source) {
  const titles = [];
  for await (const { type, data } of source) {
    if (type === "test:start") {
      titles.length = data.nesting;
      titles[data.nesting] = data.name;
    }
    // The runner's own summary names no file.
    if (type === "test:summary" && data.file) yield line({ end: true });
    if (type !== "test:pass" && type !== "test:fail") continue;
    // The runner reports a file without tests, or one that crashed, as a test named
    // after the file.
    if (data.file && path.basename(data.name) === path.basename(data.file)) continue;
    if (flagged(data.todo)) continue;
    const failed = type === "test:fail";
    // A parent that failed only through its children: they are named themselves.
    if (failed && data.details?.error?.failureType === "subtestsFailed") continue;
    yield line({
      result: failed ? "failed" : flagged(data.skip) ? "skipped" : "passed",
      path: [...titles.slice(0, data.nesting), data.name],
      ...(typeof data.skip === "string" ? { reason: data.skip } : {}),
      ...(data.details?.type === "suite" ? { suite: true } : {}),
    });
  }
}
