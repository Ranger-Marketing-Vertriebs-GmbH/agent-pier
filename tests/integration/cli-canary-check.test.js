// test-runner-timeout-ms: 300000
// The CLI canary's check with a stand-in CLI from a local npm registry and test files
// made for it: which result each kind of run gives, and that nothing is left behind.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { runCheck } from "../../scripts/cli-canary/check.mjs";
import { isResult } from "../../scripts/cli-canary/result-schema.mjs";
import { target as realTarget } from "../../scripts/cli-canary/targets.mjs";
import { markedProcesses } from "../../scripts/test-process-sweep.mjs";

const script = fileURLToPath(
  new URL("../../scripts/cli-canary/check.mjs", import.meta.url),
);
const npmPackage = "agentpier-canary-stand-in";
const executable = { mode: 0o755 };
const { minVersion } = realTarget("codex");

/**
 * An npm registry with one package; its `codex` prints the version it is told.
 * `releases` replaces the `bin` or the `program` of single versions; null leaves the
 * program out.
 */
async function registry(
  t,
  root,
  versions,
  { bin: bins = { codex: "codex" }, releases = {} } = {},
) {
  const tarballs = {};
  const listed = {};
  let url;
  for (const [version, printed] of Object.entries(versions)) {
    const folder = path.join(root, `package-${version}`, "package");
    fs.mkdirSync(folder, { recursive: true });
    const { bin = bins, program } = releases[version] ?? {};
    const manifest = {
      name: npmPackage,
      version,
      bin,
      // Without its script the CLI does not run, as Claude Code and OpenCode.
      scripts: { postinstall: `echo ${printed} > version` },
    };
    fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify(manifest));
    // The texts are looked for in executables of at least a megabyte.
    const text =
      program ??
      `#!/bin/sh\ncat "$(dirname "$(readlink -f "$0")")/version"\nexit $?\n# Select model ${"x".repeat(1100000)}\n`;
    if (program !== null) fs.writeFileSync(path.join(folder, "codex"), text, executable);
    const file = path.join(root, `${version}.tgz`);
    execFileSync("tar", ["-czf", file, "-C", path.dirname(folder), "package"]);
    tarballs[`/${version}.tgz`] = fs.readFileSync(file);
    listed[version] = manifest;
  }
  const server = http.createServer((req, res) => {
    if (tarballs[req.url]) return res.end(tarballs[req.url]);
    if (req.url !== `/${npmPackage}`) return res.writeHead(404).end("{}");
    const packages = Object.entries(listed).map(([version, manifest]) => {
      const body = tarballs[`/${version}.tgz`];
      const integrity = `sha512-${createHash("sha512").update(body).digest("base64")}`;
      const dist = { tarball: `${url}/${version}.tgz`, integrity };
      return [version, { ...manifest, hasInstallScript: true, dist }];
    });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ name: npmPackage, versions: Object.fromEntries(packages) }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return url;
}

const codex = `
import { execFileSync } from "node:child_process";
const version = execFileSync("codex", ["--version"], { encoding: "utf8" }).trim();
`;
const head = `
import test from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";
`;

/**
 * Checks version 2.0.0 (minVersion 1.0.0) of the stand-in with `sources` as test files.
 * `tools` are the shell scripts standing in for tmux and nono.
 */
async function check(
  t,
  sources,
  { versions, bins, releases, tools, version = "2.0.0", ...options } = {},
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-canary-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  fs.mkdirSync(bin);
  for (const [name, text] of Object.entries(tools ?? { tmux: "exit 0", nono: "exit 0" }))
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${text}\n`, executable);
  fs.mkdirSync(path.join(root, "tests"));
  const files = Object.entries(sources).map(([name, source]) => {
    const file = `tests/${name}.test.mjs`;
    fs.writeFileSync(path.join(root, file), head + source.replaceAll("ROOT", root));
    return { file, env: { CANARY_BIN: "$CLI" } };
  });
  const url = await registry(
    t,
    root,
    versions ?? { "1.0.0": "codex 1.0.0", "2.0.0": "codex 2.0.0" },
    { bin: bins, releases },
  );
  const out = path.join(root, "out", "result.json");
  const temporary = () =>
    fs.readdirSync("/tmp").filter((name) => name.startsWith("apc-"));
  const before = temporary();
  const code = await runCheck({
    target: {
      cli: "codex",
      npmPackage,
      minVersion: "1.0.0",
      files,
      allowedSkips: [],
      ...options.target,
    },
    version,
    texts: ["Select model"],
    root,
    out,
    registry: url,
    callerPath: `${bin}${path.delimiter}${process.env.PATH}`,
    ...options.check,
  });
  assert.deepEqual(fs.readdirSync(path.join(root, ".cache")), []);
  const mine = temporary().filter((name) => !before.includes(name));
  const log = fs.readFileSync(`${out}.log`, "utf8");
  assert.deepEqual(
    mine.filter((name) => log.includes(name)),
    [],
  );
  assert.deepEqual(markedProcesses([`${root}/`]), []);
  assert.ok(isResult({ ...JSON.parse(fs.readFileSync(out, "utf8")), minVersion }));
  return { code, log, root, result: JSON.parse(fs.readFileSync(out, "utf8")) };
}

const good = `test("works", () => assert.ok(process.env.CANARY_BIN));`;
const name = (file) => `tests/${file}.test.mjs`;

test("a release whose tests pass", async (t) => {
  const { code, result, log } = await check(t, {
    good: `${codex}
      test("runs the installed CLI", () => {
        assert.equal(version, "codex 2.0.0");
        assert.equal(process.env.CANARY_BIN.endsWith("/bin/codex"), true);
      });
      test("sees nothing of the caller", () => {
        assert.ok(process.env.HOME.startsWith("ROOT/.cache/"));
        assert.equal(process.env.NODE_TEST_CONTEXT !== undefined, true);
        assert.equal(process.env.CANARY_SECRET, undefined);
        assert.equal(process.env.PATH.includes("ROOT/bin"), false);
      });
      console.log("OUTPUT OF A TEST");`,
    other: `test("other CLI", { skip: "Claude Code is not installed" }, () => {}); ${good}`,
  });
  assert.equal(code, 0, log);
  assert.deepEqual(result, {
    schema: 1,
    cli: "codex",
    version: "2.0.0",
    system: process.platform === "darwin" ? "macos" : "linux",
    minVersion: "1.0.0",
    status: "passed",
    stage: "tests",
    failures: [],
    missingTexts: [],
    flaky: [],
    unchecked: [],
  });
  assert.match(log, /OUTPUT OF A TEST/);
});

test("tests about another CLI alone are not run", async (t) => {
  const fails = (title) => `test("${title}", () => assert.fail());`;
  const { code, result, log } = await check(t, {
    mixed: `${good} ${fails("a sandboxed Claude Code starts")} ${fails("opencode reads")}
      test("Codex beside Claude", () => console.log("RAN BESIDE"));`,
    foreign: fails("Claude Code only"),
  });
  assert.equal(code, 1, log);
  assert.match(log, /RAN BESIDE/);
  // A listed file in which no test is left is still a failure.
  assert.deepEqual(result.failures, [
    { file: name("foreign"), test: null, minVersion: "failed" },
  ]);
});

test("what fails twice is compared with minVersion; a flake is no failure", async (t) => {
  const { code, result, log } = await check(
    t,
    {
      broken: `${codex}
        test("group", async (t) => {
          await t.test("new", () => assert.notEqual(version, "codex 2.0.0"));
          await t.test("always", () => assert.fail());
          await t.test("fine", () => {});
        });
        test("skipped", { skip: "codex is not installed" }, () => {});`,
      flaky: `test("second time", () => {
          const seen = fs.existsSync("ROOT/seen");
          fs.writeFileSync("ROOT/seen", "");
          assert.ok(seen);
        });`,
      crash: `${codex} if (version === "codex 2.0.0") process.exit(7); ${good}`,
      // Exit code 0, and a test that never ran.
      silent: `${good} test("ends the file", async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          process.exit(0);
        });`,
      // Registers its last test once the runner has ended the file.
      late: `${good} await new Promise((resolve) => setTimeout(resolve, 200));
        test("never runs", () => assert.fail());`,
      empty: "",
      good,
    },
    { check: { texts: ["Select model", "Gone"] } },
  );
  assert.equal(code, 1, log);
  assert.equal(result.status, "failed");
  assert.equal(result.stage, "tests");
  assert.deepEqual(result.failures, [
    { file: name("broken"), test: "group > new", minVersion: "passed" },
    { file: name("broken"), test: "group > always", minVersion: "failed" },
    { file: name("broken"), test: "skipped", minVersion: "failed" },
    { file: name("crash"), test: null, minVersion: "passed" },
    { file: name("silent"), test: null, minVersion: "failed" },
    { file: name("late"), test: null, minVersion: "failed" },
    { file: name("empty"), test: null, minVersion: "failed" },
  ]);
  assert.deepEqual(result.flaky, [name("flaky")]);
  assert.deepEqual(result.missingTexts, ["Gone"]);
});

test("a hanging file is ended with everything it started", async (t) => {
  const { code, result, log } = await check(
    t,
    {
      // Blocks its event loop, so no timeout of node:test ends it.
      hang: `import { spawn } from "node:child_process";
        ${good}
        test("hangs", () => {
          // Not a program of macOS, whose environment ps does not show.
          spawn(process.execPath, ["-e", "setTimeout(() => {}, 300000)"], { detached: true, stdio: "ignore" }).unref();
          for (;;);
        });`,
    },
    { check: { limitMs: 3000 }, version: "1.0.0" },
  );
  assert.equal(code, 1, log);
  // The checked version is minVersion: there is nothing to compare with.
  assert.deepEqual(result.failures, [
    { file: name("hang"), test: null, minVersion: "unknown" },
  ]);
  assert.match(log, /ENDED at the limit/);
  assert.match(log, /STOPPED \(outlived its run\): .*300000/);
});

const hang = `${good} test("hangs", () => { for (;;); });`;

test("a budget that ends keeps what failed until then", async (t) => {
  const started = Date.now();
  const { code, result, log } = await check(
    t,
    // One file after the other: "two" is cut short, "three" never runs.
    { one: `test("broken", () => assert.fail());`, two: hang, three: good },
    { check: { budgetMs: 20000, limitMs: 60000, parallel: 1 } },
  );
  assert.ok(Date.now() - started < 40000);
  assert.equal(code, 1, log);
  assert.deepEqual(result.failures, [
    { file: name("one"), test: "broken", minVersion: "unknown" },
  ]);
  assert.deepEqual(result.unchecked, [name("two"), name("three")]);
  assert.match(log, /Not checked for want of time: tests\/two\S+, tests\/three/);
});

test("a budget that ends before anything failed is no finding", (t) =>
  fault(
    t,
    "tests",
    /ERROR: The time was up/,
    { check: { budgetMs: 15000, limitMs: 60000 } },
    { good, hang },
  ));

test("a release that cannot say its version does not start", async (t) => {
  const broken = { "1.0.0": "codex 1.0.0", "2.0.0": "" };
  const { code, result, log } = await check(t, { good }, { versions: broken });
  assert.equal(code, 1, log);
  assert.deepEqual([result.status, result.stage], ["failed", "start"]);
  assert.deepEqual([result.failures, result.missingTexts, result.flaky], [[], [], []]);
  // minVersion neither, or not there to ask: it may be the runner.
  await fault(t, "install", /codex 2\.0\.0 does not say its version/, {
    versions: { "1.0.0": "", "2.0.0": "" },
  });
  await fault(t, "install", /codex 2\.0\.0 does not say its version/, {
    versions: { "2.0.0": "" },
  });
});

for (const [kind, release] of Object.entries({
  "a program of another format": { program: "\x7fELF not for this machine" },
  "a program whose interpreter is missing": { program: "#!/nowhere/interpreter\n" },
  "no program where its package names one": { program: null },
  "its command under another name": { bin: { "codex-next": "codex" } },
}))
  test(`a release with ${kind} does not start`, async (t) => {
    const { code, result, log } = await check(
      t,
      { good },
      { releases: { "2.0.0": release } },
    );
    assert.equal(code, 1, log);
    assert.deepEqual([result.status, result.stage], ["failed", "start"]);
    // minVersion the same: it may be the runner.
    await fault(t, "install", /ERROR: codex 2\.0\.0 /, {
      releases: { "1.0.0": release, "2.0.0": release },
    });
  });

test("a CLI that no longer answers after the tests keeps what failed", async (t) => {
  const breaks = `test("breaks the CLI", () => {
      const folder = fs.realpathSync(process.env.CANARY_BIN).replace(/[^/]+$/, "");
      fs.writeFileSync(folder + "version", "");
    });`;
  const sources = {
    good: `${good} ${breaks}`,
    broken: `test("broken", () => assert.fail());`,
  };
  const { code, result, log } = await check(t, sources);
  assert.equal(code, 1, log);
  assert.deepEqual(result.failures, [
    { file: name("broken"), test: "broken", minVersion: "failed" },
  ]);
  assert.match(log, /codex 2\.0\.0 does not say its version/);
  // Nothing failed: which release passed is not known.
  await fault(t, "tests", /does not say its version/, undefined, { good: sources.good });
});

test("a CLI that replaced itself during the tests is no finding", (t) =>
  fault(t, "tests", /not version 2\.0\.0/, undefined, {
    good: `${good} test("updates", () => {
      const folder = fs.realpathSync(process.env.CANARY_BIN).replace(/[^/]+$/, "");
      fs.writeFileSync(folder + "version", "codex 9.9.9");
    });`,
  }));

test("locked folders and folders beside TMPDIR do not stay", async (t) => {
  const { code, root, log } = await check(
    t,
    {
      folders: `import * as promises from "node:fs/promises";
        test("leaves folders and hangs", async () => {
          fs.mkdirSync(process.env.TMPDIR + "/locked/inside", { recursive: true });
          fs.chmodSync(process.env.TMPDIR + "/locked", 0o500);
          fs.writeFileSync("ROOT/beside", JSON.stringify([
            fs.mkdtempSync("/tmp/apcx-"),
            await promises.mkdtemp("/tmp/apcx-"),
            await fs.promises.mkdtemp("/tmp/apcx-"),
            await new Promise((resolve) => fs.mkdtemp("/tmp/apcx-", (_error, made) => resolve(made))),
          ]));
          for (;;);
        });`,
    },
    { check: { limitMs: 3000 }, version: "1.0.0" },
  );
  assert.equal(code, 1, log);
  const beside = JSON.parse(fs.readFileSync(path.join(root, "beside"), "utf8"));
  assert.equal(beside.length, 4);
  assert.deepEqual(beside.filter(fs.existsSync), []);
  assert.doesNotMatch(log, /Could not remove/);
});

test("a fault before the first command still writes a result", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-canary-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, ".cache"), "");
  const out = path.join(root, "result.json");
  const target = realTarget("codex");
  assert.equal(await runCheck({ target, version: "2.0.0", root, out }), 2);
  const result = JSON.parse(fs.readFileSync(out, "utf8"));
  assert.deepEqual([result.status, result.stage], ["error", "prerequisites"]);
  assert.ok(isResult(result));
});

test("without minVersion a failure stays a failure", async (t) => {
  const { code, result, log } = await check(
    t,
    { broken: `test("broken", () => assert.fail());` },
    { versions: { "2.0.0": "codex 2.0.0" } },
  );
  assert.equal(code, 1, log);
  assert.deepEqual(result.failures, [
    { file: name("broken"), test: "broken", minVersion: "unknown" },
  ]);
});

const fault = async (t, stage, pattern, options, sources = { good }) => {
  const { code, result, log } = await check(t, sources, options);
  assert.equal(code, 2, log);
  assert.equal(result.status, "error");
  assert.equal(result.stage, stage);
  assert.deepEqual([result.failures, result.missingTexts, result.flaky], [[], [], []]);
  assert.match(log, pattern);
};

test("a failed installation is no finding", (t) =>
  fault(t, "install", /installation failed/, { version: "3.0.0" }));

test("an installed CLI of another version is no finding", (t) =>
  fault(t, "install", /not version 2\.0\.0/, { versions: { "2.0.0": "codex 1.9.0" } }));

test("a second coding CLI in reach is no finding", (t) =>
  fault(t, "install", /The tests would run .*bin\/claude/, {
    bins: { codex: "codex", claude: "codex" },
  }));

test("a runner without a working tmux or nono is no finding", async (t) => {
  await fault(t, "prerequisites", /tmux is not installed/, {
    tools: {},
    check: { callerPath: "" },
  });
  await fault(t, "prerequisites", /nono wrap failed/, {
    tools: { tmux: "exit 0", nono: '[ "$1" = --version ]' },
  });
  const system = process.platform === "darwin" ? "macos" : "linux";
  const command = ["/bin/sh", "-c", "exit 1"];
  await fault(t, "prerequisites", /This runner lacks: a sandbox/, {
    target: { prerequisites: [{ system, command, reason: "a sandbox" }] },
  });
});

test("a stopped check is no finding and leaves nothing", async (t) => {
  const stopped = new AbortController();
  setTimeout(() => stopped.abort(), 300);
  await fault(t, "prerequisites", /was stopped/, {
    tools: { tmux: "sleep 60", nono: "exit 0" },
    check: { signal: stopped.signal },
  });
});

test("the command refuses anything but a known CLI and a release version", async () => {
  for (const args of [
    ["--cli", "vim", "--version", "1.0.0", "--out", "x"],
    ["--cli", "codex", "--version", "latest", "--out", "x"],
    ["--cli", "codex", "--version", "1.0.0"],
  ]) {
    const child = spawn(process.execPath, [script, ...args], { stdio: "ignore" });
    assert.equal((await once(child, "exit"))[0], 2, args.join(" "));
  }
});
