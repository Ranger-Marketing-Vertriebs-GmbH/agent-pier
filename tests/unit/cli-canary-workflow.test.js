import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { CLIS, SYSTEMS, target } from "../../scripts/cli-canary/targets.mjs";
import { cliDefinition } from "../../server/features/clis/catalog.js";

const root = path.resolve(import.meta.dirname, "../..");
const folder = path.join(root, ".github/workflows");
const source = fs.readFileSync(path.join(folder, "cli-canary.yml"), "utf8");
const workflow = YAML.parse(source);
const { versions, check, report, complete } = workflow.jobs;
const allSteps = Object.values(workflow.jobs).flatMap((job) => job.steps);
const using = (job, action) =>
  job.steps.filter((step) => step.uses?.startsWith(`${action}@`));
const running = (job, text) => job.steps.find((step) => step.run?.includes(text));

test("the canary runs daily, by hand and for pull requests that change it", () => {
  assert.deepEqual(Object.keys(workflow.on).sort(), [
    "pull_request",
    "schedule",
    "workflow_dispatch",
  ]);
  assert.deepEqual(workflow.on.schedule, [{ cron: "17 5 * * *" }]);
  const files = CLIS.flatMap((cli) => target(cli).files.map(({ file }) => file));
  assert.deepEqual(
    [...workflow.on.pull_request.paths].sort(),
    [
      ".github/workflows/cli-canary.yml",
      "scripts/cli-canary/**",
      "tests/canary/**",
      ...new Set(files),
    ].sort(),
  );
  const { cli, version } = workflow.on.workflow_dispatch.inputs;
  assert.deepEqual(cli.options, ["all", ...CLIS]);
  assert.equal(cli.default, "all");
  assert.equal(version.required, false);
});

test("no other workflow runs the canary, so no release or merge waits for it", () => {
  for (const name of fs.readdirSync(folder)) {
    if (name === "cli-canary.yml") continue;
    assert.doesNotMatch(
      fs.readFileSync(path.join(folder, name), "utf8"),
      /canary/i,
      name,
    );
  }
});

test("only the report job may write, and only issues", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(Object.keys(workflow.jobs), [
    "versions",
    "check",
    "report",
    "complete",
  ]);
  assert.equal(complete.permissions, undefined);
  assert.equal(versions.permissions, undefined);
  assert.equal(check.permissions, undefined);
  assert.deepEqual(report.permissions, { contents: "read", issues: "write" });
});

test("no job gets a secret, and only the report step gets the token", () => {
  assert.doesNotMatch(source, /secrets/);
  const holders = allSteps.filter((step) => /github\.token/.test(JSON.stringify(step)));
  assert.deepEqual(holders, [running(report, "report.mjs")]);
  for (const scope of [workflow, versions, check, report, complete])
    assert.equal(scope.env, undefined);
});

test("no checkout keeps credentials", () => {
  for (const job of [versions, check, report]) {
    const checkouts = using(job, "actions/checkout");
    assert.equal(checkouts.length, 1);
    assert.deepEqual(checkouts[0].with, { "persist-credentials": false });
  }
});

test("every action is pinned to a commit", () => {
  const actions = allSteps.filter((step) => step.uses);
  assert.ok(actions.length);
  for (const { uses } of actions) assert.match(uses, /^actions\/[\w-]+@[0-9a-f]{40}$/);
});

test("scripts take values from the environment, never from an expression", () => {
  for (const step of allSteps) if (step.run) assert.doesNotMatch(step.run, /\$\{\{/);
});

// What a checked CLI leaves in a cache would be unpacked by a later job.
test("no job restores or saves a cache", () => {
  for (const job of [versions, check, report]) {
    const [node, ...more] = using(job, "actions/setup-node");
    assert.equal(more.length, 0);
    assert.equal(node.with.cache, undefined);
    assert.equal(node.with["package-manager-cache"], false);
  }
  assert.ok(allSteps.every((step) => !step.uses?.startsWith("actions/cache")));
});

/**
 * Runs the workflow's own version step. `latest` is what a stubbed npm answers, null
 * for a CLI it does not answer for; its pauses take no time.
 */
function resolve(t, env, latest) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "canary-workflow-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const output = path.join(directory, "output");
  fs.writeFileSync(output, "");
  const stub = path.join(directory, "stub.mjs");
  fs.writeFileSync(
    stub,
    `const latest = ${JSON.stringify(latest)};
    const later = globalThis.setTimeout;
    globalThis.setTimeout = (run) => later(run, 0);
    globalThis.fetch = async (url) => {
      const found = Object.entries(latest).find(([name]) => url.includes(name))?.[1];
      return found
        ? Response.json({ latest: found })
        : new Response("", { status: 503 });
    };`,
  );
  const step = versions.steps.find(({ id }) => id === "versions");
  const { status } = spawnSync("bash", ["-e", "-c", step.run], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
      NODE_OPTIONS: `--import=${stub}`,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: path.join(directory, "summary"),
      ...env,
    },
  });
  const lines = fs.readFileSync(output, "utf8").trim().split("\n").filter(Boolean);
  const outputs = lines.map((line) => {
    const [, name, value] = /^(\w+)=(.*)$/.exec(line);
    return [name, JSON.parse(value)];
  });
  return { status, ...Object.fromEntries(outputs) };
}

const answers = Object.fromEntries(
  CLIS.map((cli) => [cliDefinition(cli).npmPackage, "9.8.7"]),
);

test("the versions job names npm's newest releases or the wanted one", (t) => {
  const step = versions.steps.find(({ id }) => id === "versions");
  assert.deepEqual(step.env, {
    CANARY_CLI: "${{ inputs.cli }}",
    CANARY_VERSION: "${{ inputs.version }}",
  });
  const every = CLIS.map((cli) => ({ cli, version: "9.8.7" }));
  const whole = { status: 0, versions: every, expected: every, complete: true };
  for (const CANARY_CLI of ["", "all"])
    assert.deepEqual(resolve(t, { CANARY_CLI, CANARY_VERSION: "" }, answers), whole);
  const one = [{ cli: "codex", version: "1.2.3" }];
  assert.deepEqual(resolve(t, { CANARY_CLI: "codex", CANARY_VERSION: "1.2.3" }, {}), {
    ...whole,
    versions: one,
    expected: one,
  });
});

test("a release npm does not name leaves the others to be checked", (t) => {
  const daily = { CANARY_CLI: "", CANARY_VERSION: "" };
  const named = (cli) => ({ cli, version: "9.8.7" });
  const partly = { ...answers, [cliDefinition("codex").npmPackage]: "9.8.7-rc.1" };
  assert.deepEqual(resolve(t, daily, partly), {
    status: 0,
    versions: [named("claude"), named("opencode")],
    expected: [named("claude"), { cli: "codex", version: null }, named("opencode")],
    complete: false,
  });
  const none = resolve(t, daily, {});
  assert.deepEqual([none.status, none.versions, none.complete], [0, [], false]);
});

test("a release that could not be read turns the run red, whatever the checks say", () => {
  assert.equal(check.if, "${{ needs.versions.outputs.versions != '[]' }}");
  assert.equal(complete.needs, "versions");
  assert.equal(complete.if, undefined);
  assert.deepEqual(complete.steps[0].env, {
    COMPLETE: "${{ needs.versions.outputs.complete }}",
  });
  assert.equal(complete.steps.length, 1);
  for (const [COMPLETE, status] of [
    ["true", 0],
    ["false", 1],
    ["", 1],
  ])
    assert.equal(
      spawnSync("bash", ["-e", "-c", complete.steps[0].run], { env: { COMPLETE } })
        .status,
      status,
    );
});

test("the versions job fails for an input that is no release and names nothing", (t) => {
  for (const env of [
    { CANARY_CLI: "codex", CANARY_VERSION: "1.2.3-beta.1" },
    { CANARY_CLI: "codex", CANARY_VERSION: "1.2.3\nversions=[]" },
    { CANARY_CLI: "all", CANARY_VERSION: "1.2.3" },
    { CANARY_CLI: "vim", CANARY_VERSION: "" },
  ]) {
    const { status, ...outputs } = resolve(t, env, answers);
    assert.notEqual(status, 0);
    assert.deepEqual(outputs, {});
  }
});

test("the check runs every CLI on every system, whatever the others do", () => {
  for (const name of ["versions", "expected", "complete"])
    assert.equal(versions.outputs[name], `\${{ steps.versions.outputs.${name} }}`);
  assert.equal(check.needs, "versions");
  assert.equal(check.strategy["fail-fast"], false);
  // All of CLIS on a daily run: see the test of the versions job.
  assert.deepEqual(check.strategy.matrix, {
    release: "${{ fromJSON(needs.versions.outputs.versions) }}",
    system: SYSTEMS,
  });
  assert.match(check["runs-on"], /matrix\.system == 'macos' && 'macos-latest'/);
  assert.equal(check["timeout-minutes"], 90);
  const step = running(check, "check.mjs");
  assert.equal(step["timeout-minutes"], 80);
  assert.equal(step["continue-on-error"], undefined);
  assert.equal(check["continue-on-error"], undefined);
});

test("macOS checks run one after the other, Linux checks beside each other", () => {
  const { group, queue, "cancel-in-progress": cancel } = check.concurrency;
  const of = (system, cli, run_id) =>
    new Function("matrix", "github", "format", `return (${group.slice(3, -2)})`)(
      { system, release: { cli } },
      { run_id },
      (text, ...values) => text.replace(/\{(\d)\}/g, (_, index) => values[index]),
    );
  assert.equal(of("macos", "claude", 1), of("macos", "codex", 2));
  const linux = [
    of("linux", "claude", 1),
    of("linux", "codex", 1),
    of("linux", "codex", 2),
  ];
  assert.equal(new Set([...linux, of("macos", "codex", 1)]).size, 4);
  // Without it a third check would push the waiting one out.
  assert.equal(queue, "max");
  assert.equal(cancel, false);
});

test("a check uploads its result and log under the names the report expects", () => {
  const step = running(check, "check.mjs");
  assert.deepEqual(step.env, {
    CLI: "${{ matrix.release.cli }}",
    VERSION: "${{ matrix.release.version }}",
    SYSTEM: "${{ matrix.system }}",
  });
  assert.match(step.run, /--out "\$RUNNER_TEMP\/canary\/\$CLI-\$SYSTEM\.json"/);
  const [upload] = using(check, "actions/upload-artifact");
  assert.equal(check.steps.at(-1), upload);
  assert.equal(upload.if, "always()");
  assert.equal(upload.with.name, "canary-${{ matrix.release.cli }}-${{ matrix.system }}");
  assert.equal(upload.with.path, "${{ runner.temp }}/canary/");
  assert.equal(upload.with["retention-days"], 14);
  assert.equal(upload.with.overwrite, true);
});

test("the report runs after failed checks, but not for a pull request", () => {
  assert.deepEqual(report.needs, ["versions", "check"]);
  assert.equal(
    report.if,
    "${{ !cancelled() && needs.versions.result == 'success' && github.event_name != 'pull_request' }}",
  );
  assert.equal(report.concurrency["cancel-in-progress"], false);
});

test("the report job runs nothing but the report of its own checkout", () => {
  assert.deepEqual(
    report.steps.filter((step) => step.run).map((step) => step.run),
    ['node scripts/cli-canary/report.mjs "$RUNNER_TEMP/canary-results"'],
  );
  const [download] = using(report, "actions/download-artifact");
  // Outside the checkout: an artifact cannot replace the script that reads it.
  assert.deepEqual(download.with, {
    pattern: "canary-*",
    path: "${{ runner.temp }}/canary-results",
  });
  assert.deepEqual(running(report, "report.mjs").env, {
    CANARY_EXPECTED: "${{ needs.versions.outputs.expected }}",
    CANARY_CLI: "${{ inputs.cli }}",
    CANARY_VERSION: "${{ inputs.version }}",
    GITHUB_TOKEN: "${{ github.token }}",
  });
});
