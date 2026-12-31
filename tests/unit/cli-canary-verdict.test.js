import test from "node:test";
import assert from "node:assert/strict";
import { fileVerdict, passedTests } from "../../scripts/cli-canary/verdict.mjs";

const file = "tests/integration/one.test.js";
const allowedSkips = [
  { file, test: "macOS only", systems: ["linux"], reason: "a reason that holds" },
];
const end = { end: true };
const loaded = { loaded: true };
const passed = (...path) => ({ result: "passed", path });
const failed = (...path) => ({ result: "failed", path });
const skipped = (reason, ...path) => ({ result: "skipped", reason, path });
const verdict = (events, extra = {}) =>
  fileVerdict({
    events: [...events, end, loaded],
    exitCode: 0,
    file,
    cli: "claude",
    system: "linux",
    allowedSkips,
    ...extra,
  });
const good = { ok: true, failed: [] };
const untitled = { ok: false, failed: [] };

test("a file whose tests all passed is good", () => {
  assert.deepEqual(verdict([passed("a"), passed("b")]), good);
});

test("a failed test is named", () => {
  assert.deepEqual(verdict([passed("a"), failed("b")], { exitCode: 1 }), {
    ok: false,
    failed: ["b"],
  });
  // Whatever the exit code says.
  assert.deepEqual(verdict([passed("a"), failed("b")]).failed, ["b"]);
});

test("a nested test is named with its parents, and only once", () => {
  const events = [failed("parent", "child"), failed("parent", "child"), passed("a")];
  assert.deepEqual(verdict(events, { exitCode: 1 }), {
    ok: false,
    failed: ["parent > child"],
  });
});

test("a skip nobody allowed fails", () => {
  for (const reason of ["set AGENTPIER_X=1", "nono is not installed", undefined])
    assert.deepEqual(verdict([passed("a"), skipped(reason, "b")]), {
      ok: false,
      failed: ["b"],
    });
});

test("an allowed skip counts only in its file and on its system", () => {
  const events = [passed("a"), skipped("why", "macOS only")];
  assert.deepEqual(verdict(events), good);
  const refused = { ok: false, failed: ["macOS only"] };
  assert.deepEqual(verdict(events, { system: "macos" }), refused);
  assert.deepEqual(verdict(events, { file: "tests/other.test.js" }), refused);
});

test("another CLI may be missing, the checked one may not", () => {
  const texts = {
    claude: ["claude is not installed", "Claude Code is not installed"],
    codex: ["codex is not installed", "codex CLI is not installed"],
    opencode: ["opencode CLI is not installed", "OpenCode 2 is not installed"],
  };
  for (const cli of Object.keys(texts))
    for (const [named, reasons] of Object.entries(texts))
      for (const reason of reasons)
        assert.equal(
          verdict([passed("a"), skipped(reason, "b")], { cli }).ok,
          named !== cli,
          `${reason} while checking ${cli}`,
        );
  // Names another CLI, but is no statement about its installation.
  assert.equal(verdict([passed("a"), skipped("codex is broken", "b")]).ok, false);
});

test("a file in which no test passed fails without a title", () => {
  assert.deepEqual(verdict([]), untitled);
  assert.deepEqual(verdict([skipped("codex is not installed", "b")]), untitled);
  assert.deepEqual(
    verdict([{ result: "passed", path: ["group"], suite: true }]),
    untitled,
  );
});

test("an exit without a failed test fails without a title", () => {
  assert.deepEqual(verdict([passed("a")], { exitCode: 1 }), untitled);
  // Ended by a signal.
  assert.deepEqual(verdict([passed("a")], { exitCode: null }), untitled);
});

test("a file that ended before it reported all its tests fails", () => {
  const early = { events: [passed("a")], exitCode: 0 };
  assert.deepEqual(verdict([], early), untitled);
  assert.deepEqual(verdict([], { ...early, events: [failed("b")] }).failed, ["b"]);
});

test("the passed tests are named as the failed ones are", () => {
  const events = [passed("p", "c"), failed("x"), skipped("why", "y"), passed("p"), end];
  assert.deepEqual(passedTests(events), ["p > c", "p"]);
});
