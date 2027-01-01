// Checks one exact release of a coding CLI against AgentPier (docs/testing.md):
//   node scripts/cli-canary/check.mjs --cli <id> --version <x.y.z> --out <result.json>
// Exit code 0: passed, 1: the release or AgentPier failed, 2: the check could not run
// (installation, tmux, nono, this script). The result file holds only names from our own
// lists; the output of the CLI and the tests goes to the job log and to `<out>.log`.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { removeTreeSync } from "../../server/lib/remove-tree.js";
import { terminalTexts } from "../../tests/canary/terminal-texts.js";
import { sweepRun } from "../test-process-sweep.mjs";
import {
  CheckError,
  MINUTE,
  NoVersion,
  TimeUp,
  createRunner,
  onPath,
  thisSystem,
} from "./runner.mjs";
import { missingTexts } from "./scan-texts.mjs";
import { SCHEMA, isRelease } from "./result-schema.mjs";
import { CLIS, otherClisOnly, target as targetOf } from "./targets.mjs";
import { fileVerdict, passedTests } from "./verdict.mjs";

const checkout = fileURLToPath(new URL("../..", import.meta.url));

const newResult = ({ cli, minVersion }, version, system) => ({
  schema: SCHEMA,
  cli,
  version,
  system,
  minVersion,
  status: "error",
  stage: "prerequisites",
  failures: [],
  missingTexts: [],
  flaky: [],
  // Listed files the time did not suffice for.
  unchecked: [],
});

/** The regular executables of an installed package that may hold the CLI itself. */
function largeExecutables(folder) {
  return fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => {
      const { mode, size } = fs.statSync(file);
      return mode & 0o111 && size > 1024 * 1024;
    });
}

/**
 * Runs the check and resolves the result (its shape is fixed: the report job reads it).
 * Everything lies in throwaway folders, and no variable of the caller reaches a CLI. The
 * options other than `version` exist for the tests of this file.
 */
export async function checkCli({
  target,
  version,
  texts = terminalTexts[target.cli].map(({ text }) => text),
  root = checkout,
  system = thisSystem,
  callerPath = process.env.PATH ?? "",
  registry,
  limitMs = 15 * MINUTE,
  testTimeoutMs = 5 * MINUTE,
  // For everything the check does. At its end running files are ended and the result is
  // written; the last look at the version and the cleanup may take five minutes more.
  // The workflow ends the step after 80 minutes.
  budgetMs = 65 * MINUTE,
  parallel = 3,
  log = () => {},
  signal,
}) {
  const { cli, minVersion } = target;
  const deadline = Date.now() + budgetMs;
  const result = newResult(target, version, system);
  const scratch = path.join(root, ".cache");
  let work;
  let temporary;
  let tools;
  let runner;

  /** Whether the runner has what the tests need, whatever the CLI does. */
  async function prerequisites() {
    fs.mkdirSync(tools);
    const folders = callerPath.split(path.delimiter);
    // Links in a folder of their own: beside the originals other CLIs may lie.
    for (const name of ["tmux", "nono"]) {
      const file = onPath(name, folders);
      if (!file) throw new CheckError(`${name} is not installed.`);
      fs.symlinkSync(fs.realpathSync(file), path.join(tools, name));
    }
    const env = runner.environment();
    const other = runner.foundClis(env)[0];
    if (other)
      throw new CheckError(`${other.path} would be found by the tests; remove it.`);
    for (const [name, ...args] of [
      ["tmux", "-V"],
      ["nono", "--version"],
      // The kernel of some hosts (containers above all) has no sandbox for it.
      ["nono", "wrap", "-s", "--allow-cwd", "--", "/bin/sh", "-c", "exit 0"],
    ]) {
      // Not in the home folder, which nono shares with nobody: its state lies there.
      const probe = await runner.run(path.join(tools, name), args, {
        env,
        cwd: tools,
        limit: MINUTE,
      });
      log(`${name} ${args[0]}: ${probe.output}`);
      if (probe.exitCode !== 0) throw new CheckError(`${name} ${args[0]} failed here.`);
    }
    for (const { system: only, command, reason } of target.prerequisites ?? []) {
      if (only !== system) continue;
      const [name, ...args] = command;
      const probe = await runner.run(name, args, { env, cwd: tools, limit: MINUTE });
      log(`${command.join(" ")}: ${probe.output}`);
      if (probe.exitCode !== 0) throw new CheckError(`This runner lacks: ${reason}.`);
    }
  }

  /** Whether minVersion starts here, where the checked release did not. */
  async function minimumStarts() {
    if (minVersion === version) return false;
    try {
      await runner.install(minVersion);
      return true;
    } catch (error) {
      if (!(error instanceof CheckError) || signal?.aborted) throw error;
      log(`${minVersion} does not start either: ${error.message}\n`);
      return false;
    }
  }

  /** Runs one listed file against the CLI in `prefix`. */
  async function runFile({ file, env: switches }, prefix, label) {
    const command = path.join(prefix, "bin", cli);
    const env = runner.environment(prefix);
    const lines = path.join(env.TMPDIR, "events.jsonl");
    const notes = path.join(env.TMPDIR, "notes.jsonl");
    for (const [name, value] of Object.entries(switches))
      env[name] = value === "$CLI" ? command : value;
    Object.assign(env, {
      AGENTPIER_CLI_CONTRACT_DATA_DIR: path.resolve(prefix, "../.."),
      AGENTPIER_SCRIPT_LANGUAGE: "en",
      // As in scripts/test-runner.mjs: files running beside each other load the host.
      AGENTPIER_GIT_DISCOVERY_TIMEOUT_MS: "20000",
      AGENTPIER_TEST_SHARED_TMPDIR: temporary,
    });
    const helper = (name) => pathToFileURL(path.join(checkout, "tests/helpers", name));
    const watch = new URL("file-watch.mjs", import.meta.url);
    watch.searchParams.set("file", pathToFileURL(path.join(root, file)).href);
    watch.searchParams.set("out", notes);
    log(`START ${file} (${label})\n`);
    const { exitCode, output, seconds, cut } = await runner.run(
      process.execPath,
      [
        ...["--import", helper("tmux-reaper.js").href],
        ...["--import", helper("forced-exit-collect.js").href],
        ...["--import", watch.href],
        ...["--test", "--test-force-exit", `--test-timeout=${testTimeoutMs}`],
        `--test-skip-pattern=${otherClisOnly(cli)}`,
        ...["--test-reporter=spec", "--test-reporter-destination=stdout"],
        `--test-reporter=${new URL("reporter.mjs", import.meta.url).href}`,
        `--test-reporter-destination=${lines}`,
        file,
      ],
      { env, cwd: root, limit: limitMs },
    );
    const events = [...readEvents(lines), ...readEvents(notes)];
    // The file could be written by the CLI too: nothing but a folder in /tmp.
    for (const { folder } of events)
      if (/^\/tmp\/(?!\.)[^/]+$/.test(folder ?? "")) removeLeft(folder);
    const { allowedSkips } = target;
    const verdict = fileVerdict({ events, exitCode, file, cli, system, allowedSkips });
    log(
      `===== ${file} (${label})\n${output}` +
        `===== ${verdict.ok ? "ok" : "FAILED"} ${file} (${label}), ${seconds} s, exit ${exitCode}` +
        `${verdict.failed.map((title) => `\n  ${title}`).join("")}\n`,
    );
    return { ...verdict, cut, passed: passedTests(events) };
  }

  function removeLeft(folder) {
    try {
      removeTreeSync(path.dirname(folder), path.basename(folder));
    } catch (error) {
      log(`Could not remove ${folder}: ${error.message}\n`);
    }
  }

  /** `runFile`, or null when the time was up before the file ended by itself. */
  async function runInTime(...args) {
    try {
      const outcome = await runFile(...args);
      return outcome.cut ? null : outcome;
    } catch (error) {
      if (error instanceof TimeUp) return null;
      throw error;
    }
  }

  /** How each failure of `entry` fares with minVersion. */
  async function withMinimum(entry, failed, prefix) {
    const unknown = failed.map(() => "unknown");
    if (!prefix) return unknown;
    const before = await runInTime(entry, prefix, minVersion);
    if (!before) {
      log(`No time left to run ${entry.file} with ${minVersion}.\n`);
      return unknown;
    }
    return failed.map((title) => {
      if (before.ok && title === null) return "passed";
      if (title === null) return before.failed.length ? "unknown" : "failed";
      if (before.failed.includes(title)) return "failed";
      return before.passed.includes(title) ? "passed" : "unknown";
    });
  }

  async function check() {
    // The home folder lies in the checkout, as in the nono tests: nono keeps its state
    // there and refuses a place its profiles can read, such as the temporary folder.
    fs.mkdirSync(scratch, { recursive: true });
    work = fs.mkdtempSync(path.join(scratch, "cli-canary-"));
    // Short: a Unix socket path holds about 100 bytes.
    temporary = fs.mkdtempSync(path.join("/tmp", "apc-"));
    tools = path.join(work, "tools");
    runner = createRunner({
      target,
      system,
      work,
      temporary,
      tools,
      callerPath,
      registry,
      deadline,
      log,
      signal,
    });
    await prerequisites();
    result.stage = "install";
    let prefix;
    try {
      prefix = await runner.install(version);
    } catch (error) {
      if (!(error instanceof NoVersion) || !(await minimumStarts())) throw error;
      log(`${error.message} ${minVersion} does, here.\n`);
      Object.assign(result, { status: "failed", stage: "start" });
      return;
    }
    result.stage = "tests";
    result.missingTexts = missingTexts(largeExecutables(prefix), texts);
    if (result.missingTexts.length)
      log(`Not in the binary: ${result.missingTexts.join(" | ")}\n`);

    const outcomes = new Map();
    const queue = [...target.files];
    const worker = async () => {
      for (let entry; (entry = queue.shift());)
        outcomes.set(entry, await runInTime(entry, prefix, version));
    };
    await settleAll(Array.from({ length: parallel }, worker));

    // Alone, so that the load of the others explains nothing.
    const twice = [];
    const unchecked = [];
    for (const entry of target.files) {
      const first = outcomes.get(entry);
      if (!first) unchecked.push(entry.file);
      if (!first || first.ok) continue;
      // Without the time for it, what failed once is the finding.
      const again = await runInTime(entry, prefix, `${version}, again`);
      if (!again) log(`No time left to run ${entry.file} again.\n`);
      const second = again ?? first;
      if (second.ok) {
        result.flaky.push(entry.file);
        continue;
      }
      // The tests that failed both times; else what the undisturbed run says.
      const both = second.failed.filter((title) => first.failed.includes(title));
      const named = both.length ? both : second.failed;
      twice.push({ entry, failed: named.length ? named : [null] });
    }

    // A CLI that replaced itself meanwhile: which release was tested is not known. One that
    // gives no answer now, on a loaded runner too, takes back nothing that failed.
    try {
      const env = runner.environment(prefix);
      await runner.confirmVersion(prefix, version, env, { last: true });
    } catch (error) {
      const found = twice.length || result.missingTexts.length;
      if (!(error instanceof NoVersion) || !found) throw error;
      log(`After the tests: ${error.message}\n`);
    }
    if (unchecked.length) log(`Not checked for want of time: ${unchecked.join(", ")}\n`);

    let minimum = null;
    if (twice.length && minVersion !== version)
      try {
        minimum = await runner.install(minVersion);
      } catch (error) {
        if (!(error instanceof CheckError) || signal?.aborted) throw error;
        log(`No comparison with ${minVersion}: ${error.message}\n`);
      }
    for (const { entry, failed } of twice) {
      const states = await withMinimum(entry, failed, minimum);
      failed.forEach((test, index) =>
        result.failures.push({ file: entry.file, test, minVersion: states[index] }),
      );
    }
    const failed = result.failures.length || result.missingTexts.length;
    if (unchecked.length && !failed) throw new TimeUp();
    result.unchecked = unchecked;
    result.status = failed ? "failed" : "passed";
  }

  const stop = () => runner?.stop();
  signal?.addEventListener("abort", stop);
  try {
    await check();
  } catch (error) {
    // Half a finding is none: what was found so far stays in the log.
    Object.assign(result, { status: "error", failures: [], missingTexts: [], flaky: [] });
    log(`ERROR: ${error instanceof CheckError ? error.message : error.stack}\n`);
  } finally {
    signal?.removeEventListener("abort", stop);
    stop();
    const folders = [work, temporary].filter(Boolean);
    if (folders.length) sweepRun(folders);
    folders.forEach(removeLeft);
  }
  return result;
}

/** Waits for all, then throws the first error: no run outlives the check. */
async function settleAll(promises) {
  const failed = (await Promise.allSettled(promises)).find((one) => one.reason);
  if (failed) throw failed.reason;
}

/** The reporter's lines; a file ended in the middle of one leaves it unreadable. */
function readEvents(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return [JSON.parse(line) ?? {}];
      } catch {
        return [];
      }
    });
}

/** Checks and writes `out` and `<out>.log`; resolves the exit code. */
export async function runCheck({ out, print = () => {}, ...options }) {
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const logFile = `${out}.log`;
  fs.writeFileSync(logFile, "");
  const log = (text) => {
    const line = text.endsWith("\n") ? text : `${text}\n`;
    fs.appendFileSync(logFile, line);
    print(line);
  };
  const result = await checkCli({ ...options, log });
  const json = `${JSON.stringify(result, null, 2)}\n`;
  fs.writeFileSync(out, json);
  log(json);
  return { passed: 0, failed: 1, error: 2 }[result.status];
}

async function main() {
  const option = { type: "string" };
  const { cli, version, out } = parseArgs({
    options: { cli: option, version: option, out: option },
  }).values;
  if (!CLIS.includes(cli) || !isRelease(version) || !out)
    throw new Error("Usage: check.mjs --cli <id> --version <x.y.z> --out <result.json>");
  const stopped = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(name, () => stopped.abort());
  return runCheck({
    target: targetOf(cli),
    version,
    out,
    print: (text) => process.stdout.write(text),
    signal: stopped.signal,
  });
}

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(error.message);
      process.exitCode = 2;
    },
  );
