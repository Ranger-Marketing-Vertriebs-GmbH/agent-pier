import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CODING_CLI_IDS, cliDefinition } from "../../server/features/clis/catalog.js";
import {
  CLIS,
  SYSTEMS,
  otherClisOnly,
  resolveVersions,
  target,
} from "../../scripts/cli-canary/targets.mjs";
import { titleMatcher } from "../../scripts/cli-canary/titles.mjs";
import { terminalTexts } from "../canary/terminal-texts.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const lists = (cli, file) => target(cli).files.some((one) => one.file === file);

test("a misspelt title is not taken for a test", () => {
  const source = read("tests/integration/model-vault-e2e.test.js");
  const has = titleMatcher(source);
  assert.ok(has("opencode adapter-route answers through the door"));
  assert.ok(!has("opencode adaptr-route answers through the door"));
});

const env = Object.fromEntries(
  [
    ["AGENTPIER_CLI_MCP_CONTRACT", "1", "cli-mcp-contract", "codex-mcp-login-contract"],
    [
      "AGENTPIER_CLI_HOOK_CONTRACT",
      "1",
      "claude-activity-hooks-contract",
      "claude-plan-approval-contract",
      "answer-stop-claude",
    ],
    ["AGENTPIER_CLI_MCP_LOGIN_PROBE", "1", "cli-mcp-login-probe"],
    ["AGENTPIER_CLI_MODEL_DOOR_CONTRACT", "1", "model-vault-e2e"],
    [
      "AGENTPIER_TEST_CODEX_BIN",
      "$CLI",
      "codex-activity-native",
      "codex-remote-reload-native",
      "codex-account-transfer-native",
      "codex-question-native",
      "answer-stop-codex",
    ],
    [
      "AGENTPIER_TEST_OPENCODE",
      "$CLI",
      "opencode-real-answer-stop",
      "opencode-real-contract",
      "opencode-real-history",
      "opencode-real-launch",
      "opencode-real-pipeline",
      "opencode-real-reads",
      "nono-opencode-needs",
    ],
  ].flatMap(([name, value, ...files]) => files.map((file) => [file, { [name]: value }])),
);

const files = {
  claude: [
    "cli-mcp-contract",
    "cli-mcp-login-probe",
    "model-vault-e2e",
    "adapter-cli-smoke",
    "claude-activity-hooks-contract",
    "claude-plan-approval-contract",
    "answer-stop-claude",
    "claude-real-reads",
    "nono-cli-needs",
  ],
  codex: [
    "cli-mcp-contract",
    "cli-mcp-login-probe",
    "model-vault-e2e",
    "adapter-cli-smoke",
    "codex-mcp-login-contract",
    "codex-endpoint-catalog-cli",
    "provider-history",
    "codex-activity-native",
    "codex-remote-reload-native",
    "codex-account-transfer-native",
    "codex-question-native",
    "answer-stop-codex",
    "nono-cli-needs",
  ],
  opencode: [
    "cli-mcp-contract",
    "cli-mcp-login-probe",
    "model-vault-e2e",
    "adapter-cli-smoke",
    "opencode-real-answer-stop",
    "opencode-real-contract",
    "opencode-real-history",
    "opencode-real-launch",
    "opencode-real-pipeline",
    "opencode-real-reads",
    "nono-opencode-needs",
  ],
};

test("every supported coding CLI is checked, on the fixed systems", () => {
  assert.deepEqual([...CLIS].sort(), [...CODING_CLI_IDS].sort());
  assert.deepEqual(Object.keys(terminalTexts).sort(), [...CLIS].sort());
  assert.deepEqual(SYSTEMS, ["linux", "macos"]);
});

for (const cli of CLIS) {
  test(`${cli} names its package, minimum version and test files`, () => {
    const found = target(cli);
    const definition = cliDefinition(cli);
    assert.equal(found.cli, cli);
    assert.equal(found.name, definition.name);
    assert.equal(found.npmPackage, definition.npmPackage);
    assert.equal(found.minVersion, definition.minVersion);
    assert.deepEqual(
      found.files.map(({ file }) => path.basename(file, ".test.js")),
      files[cli],
    );
    for (const { file, env: own } of found.files) {
      assert.ok(fs.existsSync(path.join(root, file)), file);
      assert.deepEqual(own, env[path.basename(file, ".test.js")] ?? {}, file);
      for (const name of Object.keys(own))
        assert.ok(
          read(file).includes(name) ||
            read("tests/helpers/opencode-real.js").includes(name),
          `${file} reads ${name}`,
        );
    }
  });

  test(`${cli} allows only skips of existing tests, each with a reason`, () => {
    const { files: listed, allowedSkips } = target(cli);
    for (const { file, test: title, systems, reason } of allowedSkips) {
      assert.ok(
        listed.some((entry) => entry.file === file),
        `${file} is listed`,
      );
      assert.ok(titleMatcher(read(file))(title), `${file} has "${title}"`);
      assert.ok(systems.length && systems.every((one) => SYSTEMS.includes(one)));
      assert.ok(reason?.length > 20, title);
    }
  });
}

test("a check leaves out the tests that name only other CLIs", () => {
  const left = (cli, title) => {
    const [, pattern, flags] = /^\/(.*)\/(\w*)$/.exec(otherClisOnly(cli));
    return !new RegExp(pattern, flags).test(title);
  };
  const runBy = (title) => CLIS.filter((cli) => left(cli, title));
  assert.deepEqual(runBy("a sandboxed Claude Code may bind its socket"), ["claude"]);
  assert.deepEqual(runBy("Codex's app server starts"), ["codex"]);
  assert.deepEqual(runBy("a sandboxed managed opencode account"), ["opencode"]);
  assert.deepEqual(runBy("Codex reads what Claude Code wrote"), ["claude", "codex"]);
  assert.deepEqual(runBy("a sandboxed session reads its folder"), CLIS);
  // Every test of the sandbox file that starts one CLI's launch says which.
  const source = read("tests/matrix/nono-cli-needs.test.js");
  const titles = [...source.matchAll(/\btest\(\s*(["`])(.+?)\1,/g)].map((m) => m[2]);
  assert.deepEqual(
    titles.filter((title) => runBy(title).length === CLIS.length),
    [
      "a sandboxed managed ${tool} account reaches the linked folders and no more of the profile",
      "a sandboxed session runs the hook dispatcher of a release activated after it started",
    ],
  );
});

test("a file listed for one CLI loses no test by its title", () => {
  const lost = [];
  for (const cli of CLIS)
    for (const { file } of target(cli).files) {
      if (CLIS.some((one) => one !== cli && lists(one, file))) continue;
      const [, pattern, flags] = /^\/(.*)\/(\w*)$/.exec(otherClisOnly(cli));
      for (const [, , title] of read(file).matchAll(/\btest\(\s*(["'`])(.+?)\1,/g))
        if (new RegExp(pattern, flags).test(title)) lost.push(`${cli}: ${title}`);
    }
  // These read recorded files and start no CLI; the normal Node suite runs them.
  assert.equal(lost.length, 3, lost.join("\n"));
  for (const title of lost) assert.match(title, /^codex: .*claude/i);
});

test("what a runner must allow is named for one system, with a reason", () => {
  for (const cli of CLIS)
    for (const { system, command, reason } of target(cli).prerequisites) {
      assert.ok(SYSTEMS.includes(system));
      assert.match(command[0], /^\//);
      assert.ok(reason.length > 20);
    }
  assert.ok(
    target("codex").prerequisites.some(({ command }) => command[0].endsWith("/unshare")),
  );
});

test("every check on Linux needs a nono that can open single ports", (t) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "canary-nono-"));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  const ends = (command, says) => {
    fs.writeFileSync(
      path.join(bin, "nono"),
      `#!/bin/sh\n[ "$*" = "setup --check-only" ] || exit 3\n${says}\n`,
      { mode: 0o755 },
    );
    return spawnSync(command[0], command.slice(1), {
      env: { PATH: `${bin}:/usr/bin:/bin` },
    }).status;
  };
  for (const cli of CLIS) {
    const { system, command } = target(cli).prerequisites.find(({ reason }) =>
      /Landlock/.test(reason),
    );
    assert.equal(system, "linux");
    const supported = "echo '  * TCP network rule support verified'";
    assert.equal(ends(command, supported), 0);
    assert.notEqual(ends(command, "echo 'Landlock enabled'"), 0);
    assert.notEqual(ends(command, "exit 1"), 0);
  }
});

test("a caller cannot change the lists", () => {
  target("codex").files.length = 0;
  target("codex").allowedSkips[0].systems.length = 0;
  assert.ok(target("codex").files.length > 0);
  assert.ok(target("codex").allowedSkips[0].systems.length > 0);
  assert.throws(() => target("vim"), /Unknown coding CLI/);
});

function registry(tags, status = 200) {
  const asked = [];
  const fetch = async (url) => {
    asked.push(url);
    return { ok: status === 200, status, json: async () => tags(url) };
  };
  return { asked, fetch };
}
const wait = async () => {};
const latest = { claude: "2.1.358", codex: "0.180.0", opencode: "2.7.0" };
const byPackage = (url) => ({
  latest: latest[CLIS.find((cli) => url.includes(cliDefinition(cli).npmPackage))],
  beta: "9.0.0-beta.1",
});

test("the versions are the latest tag of each package", async () => {
  const { asked, fetch } = registry(byPackage);
  assert.deepEqual(
    await resolveVersions({ fetch }),
    CLIS.map((cli) => ({ cli, version: latest[cli] })),
  );
  assert.deepEqual(
    asked.sort(),
    CLIS.map(
      (cli) =>
        `https://registry.npmjs.org/-/package/${cliDefinition(cli).npmPackage}/dist-tags`,
    ).sort(),
  );
});

test("one CLI gives one entry, a given version asks nothing", async () => {
  const one = registry(byPackage);
  assert.deepEqual(await resolveVersions({ fetch: one.fetch, cli: "codex" }), [
    { cli: "codex", version: "0.180.0" },
  ]);
  assert.equal(one.asked.length, 1);
  const none = registry(byPackage);
  assert.deepEqual(
    await resolveVersions({ fetch: none.fetch, cli: "codex", version: "0.181.2" }),
    [{ cli: "codex", version: "0.181.2" }],
  );
  assert.deepEqual(none.asked, []);
});

test("the empty inputs of a scheduled run mean every CLI", async () => {
  const { fetch } = registry(byPackage);
  assert.equal((await resolveVersions({ fetch, cli: "", version: "" })).length, 3);
});

test("anything but a plain release version is refused", async () => {
  for (const version of ["2.7.0-beta.1", "latest", "1.2", "1.2.3\n", 3]) {
    const { fetch } = registry(() => ({ latest: version }));
    assert.deepEqual(await resolveVersions({ fetch, cli: "opencode", wait }), [
      { cli: "opencode", version: null },
    ]);
    if (version !== 3)
      await assert.rejects(
        resolveVersions({ fetch, cli: "opencode", version }),
        /version/i,
      );
  }
});

test("npm is asked up to three times, with a pause", async () => {
  const pauses = [];
  let answers = 0;
  const { asked, fetch } = registry(byPackage);
  const flaky = async (url) => {
    if (++answers === 1) throw new Error("socket hang up");
    if (answers === 2) return { ok: false, status: 503 };
    return fetch(url);
  };
  const options = { cli: "codex", wait: async (ms) => pauses.push(ms) };
  assert.deepEqual(await resolveVersions({ ...options, fetch: flaky }), [
    { cli: "codex", version: "0.180.0" },
  ]);
  assert.equal(asked.length, 1);
  assert.equal(pauses.length, 2);
  assert.ok(pauses.every((ms) => ms >= 1000));
});

test("a CLI npm does not answer for stops none of the others", async () => {
  const { fetch } = registry(byPackage);
  const { npmPackage } = cliDefinition("codex");
  let asked = 0;
  const partly = async (url) =>
    url.includes(npmPackage) ? (asked++, { ok: false, status: 503 }) : fetch(url);
  const said = [];
  const log = (line) => said.push(line);
  assert.deepEqual(
    await resolveVersions({ fetch: partly, wait, log }),
    CLIS.map((cli) => ({ cli, version: cli === "codex" ? null : latest[cli] })),
  );
  assert.equal(asked, 3);
  assert.equal(said.length, 3);
  assert.match(said[2], /503/);
});

test("an unknown CLI or a version for all CLIs is refused", async () => {
  const { fetch } = registry(byPackage);
  await assert.rejects(resolveVersions({ fetch, cli: "vim" }), /Unknown coding CLI/);
  await assert.rejects(resolveVersions({ fetch, version: "1.2.3" }), /CLI/);
});
