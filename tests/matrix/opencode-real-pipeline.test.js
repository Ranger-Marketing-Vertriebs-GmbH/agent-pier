// test-runner-timeout-ms: 300000
// Headless pipeline turns of a real OpenCode 2 (tests/helpers/opencode-real.js) through
// AgentPier's own pipeline driver. Skipped without AGENTPIER_TEST_OPENCODE.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { applicationFixture } from "../helpers/application.js";
import { OTHER_MODEL, realOpenCode } from "../helpers/opencode-real.js";

const call = (name, args) => `TOOL:${name} ${JSON.stringify(args)}`;
const shell = (command) => call("shell", { command, description: "test" });
const RULES = [
  { action: "shell", resource: "*", effect: "ask" },
  { action: "shell", resource: "echo forbidden*", effect: "deny" },
];

const processes = () =>
  execFileSync("/bin/ps", ["-A", "-ww", "-o", "pid=,ppid=,command="], {
    encoding: "utf8",
  })
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: +pid, ppid: +ppid, command }));

/**
 * The turn's processes: its launcher and everything below it. OpenCode's server, its
 * terminal daemon and the tool's shell each lead a process group of their own.
 */
function turnProcesses(sessionId) {
  const all = processes();
  const found = all.filter(
    ({ command }) =>
      command.includes(`${sessionId}.launch.json`) && !command.includes("tmux.sock"),
  );
  for (const parent of found)
    found.push(...all.filter(({ ppid }) => ppid === parent.pid));
  return found;
}
const running = (pids) => processes().filter(({ pid }) => pids.includes(pid));

async function until(check, what, timeout = 60000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** A fixture app whose OpenCode account runs the real binary against the script. */
async function pipelineApp(t) {
  const opencode = await realOpenCode(t, { config: { permissions: RULES } });
  if (!opencode) return null;
  const f = await applicationFixture(t);
  const app = f.application;
  // AgentPier asks a CLI for its version with no HOME: OpenCode then falls back to
  // the developer's own folders, so the wrapper names the fixture's instead.
  const bin = path.join(f.root, "opencode");
  const home = [
    `HOME=${f.home}`,
    ...["DATA", "CONFIG", "STATE", "CACHE"].map(
      (name) => `XDG_${name}_HOME=${f.home}/${name.toLowerCase()}`,
    ),
  ];
  fs.writeFileSync(
    bin,
    `#!/bin/sh\n[ -n "$HOME" ] || export ${home.join(" ")}\nexec '${opencode.bin}' "$@"\n`,
    { mode: 0o700 },
  );
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    const launch = await command(id, { opencode: bin }, login, mode, {
      ...options,
      cliVersion: opencode.version,
    });
    const { PATH, BROWSER, SPIKE_KEY } = opencode.env;
    Object.assign(launch.env, { PATH, BROWSER, SPIKE_KEY });
    // As a launch through a provider connection names its key (provider.js).
    launch.keyVariable = "SPIKE_KEY";
    launch.env.OPENCODE_DISABLE_AUTOUPDATE = "true";
    launch.env.OPENCODE_DISABLE_MODELS_FETCH = "true";
    // The scripted provider under what the launch already chose (its model).
    launch.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      ...JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT),
      ...JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT || "{}"),
    });
    assert.equal(launch.env.HOME, f.home);
    assert.ok(launch.env.XDG_DATA_HOME.startsWith(f.dataDir));
    return launch;
  };
  const account = app.accounts.create({ name: "pipeline", tool: "opencode" });
  const saved = app.pipelineDefinitions.saveProfile({
    name: "Stage",
    enabled: true,
    config: {
      accountId: account.id,
      cliTool: "opencode",
      models: { available: [""], default: "" },
      prompts: { role: "", kickoff: "Task", params: [] },
      permissions: { mode: "ask" },
      run: { autonomous: true },
    },
  });
  const pipeline = app.pipelineDefinitions.savePipeline({
    name: "Stage",
    graph: {
      entry: "work",
      nodes: [{ id: "work", kind: "profile", profileId: saved.id }],
      edges: [],
    },
  });
  const profile = app.pipelineDefinitions.snapshot(pipeline.id).profiles[saved.id];

  const start = async (prompt, { mode = "ask", model = "", resumeNativeId } = {}) => {
    const identity = {
      runId: randomUUID(),
      nodeId: "work",
      attemptId: randomUUID(),
      turnId: randomUUID(),
      sessionId: randomUUID(),
    };
    await app.pipelineDriver.start({
      ...identity,
      profileSnapshot: {
        ...profile,
        config: {
          ...profile.config,
          permissions: { mode },
          models: { available: [model], default: model },
        },
      },
      cwd: f.project,
      prompt,
      ...(resumeNativeId
        ? { kind: "gate-feedback", resumeNativeId }
        : { kind: "kickoff" }),
    });
    return identity;
  };
  /** The turn's outcome, and what its running states claimed on the way. */
  const settle = async (identity) => {
    const claimed = [];
    const outcome = await until(async () => {
      const result = await app.pipelineDriver.inspect(identity);
      if (result.status !== "running") return result;
      claimed.push(result.nativeResult);
    }, "the turn to end");
    return { ...outcome, claimed };
  };
  const made = (name) => fs.existsSync(path.join(f.project, name));
  return { f, app, opencode, start, settle, made };
}

test("a headless stage runs to its result, allows what is not denied and resumes", async (t) => {
  const p = await pipelineApp(t);
  if (!p) return;
  const { provider } = p.opencode;

  for (const mode of ["ask", "auto"]) {
    const turn = await p.settle(
      await p.start(shell(`echo x > ${mode}.txt`), { mode, model: "spike/other-model" }),
    );
    assert.equal(turn.status, "completed", turn.error);
    assert.equal(turn.nativeResult, "completed");
    assert.equal(turn.quiesced, true);
    assert.deepEqual(turn.usage, { inputTokens: 24, outputTokens: 6 });
    assert.equal(p.made(`${mode}.txt`), true, "the asking call was approved");
  }
  const asked = provider.requests.filter((request) => request.role === "tool");
  assert.ok(asked.every((request) => request.model === OTHER_MODEL.id));
  // AgentPier's own tools reach a headless turn.
  assert.ok(asked[0].tools.some((name) => name.startsWith("agentpier_memory_")));

  const denied = await p.settle(await p.start(shell("echo forbidden > denied.txt")));
  assert.equal(denied.status, "completed", denied.error);
  assert.equal(p.made("denied.txt"), false);

  // Nobody can answer a question: OpenCode cancels it and the turn goes on.
  const question = await p.settle(
    await p.start(
      call("question", {
        questions: [
          {
            question: "Pick",
            header: "Pick",
            options: [{ label: "A", description: "a" }],
          },
        ],
      }),
    ),
  );
  assert.equal(question.status, "completed", question.error);
  assert.match(provider.requests.at(-1).text, /cannot ask the user questions/);

  const again = await p.settle(
    await p.start("Follow-up", { resumeNativeId: question.nativeId }),
  );
  assert.equal(again.status, "completed", again.error);
  assert.equal(again.nativeId, question.nativeId);
  assert.ok(provider.requests.at(-1).messages.some((m) => /TOOL:question/.test(m.text)));
});

test("a stage's shell gets none of the launch's secrets", async (t) => {
  const p = await pipelineApp(t);
  if (!p) return;
  const identity = await p.start(shell("env > env.txt"));
  const turn = await p.settle(identity);
  assert.equal(turn.status, "completed", turn.error);
  const lines = fs.readFileSync(path.join(p.f.project, "env.txt"), "utf8").split("\n");
  const names = lines.map((line) => line.split("=")[0]);
  for (const name of [
    // The provider's key, which the turn itself was answered with.
    "SPIKE_KEY",
    "OPENCODE_SERVER_PASSWORD",
    "OPENCODE_CONFIG_CONTENT",
    "AGENTPIER_NATIVE_BINDING_FILE",
    "AGENTPIER_NATIVE_BINDING_TOKEN",
  ])
    assert.ok(!names.includes(name), name);
  // What a stage is meant to have stays.
  assert.ok(lines.includes("AGENTRUNNER_SANDBOX=none"));
  assert.ok(names.includes("OPENCODE_SESSION_ID"));
  // The script goes with the turn.
  const folder = path.join(p.f.dataDir, "requests", identity.sessionId);
  await until(() => !fs.existsSync(folder), "the launch's folder to go");
});

test("a stage waits for its background subagent before its result counts", async (t) => {
  const p = await pipelineApp(t);
  if (!p) return;
  const turn = await p.settle(
    await p.start(
      call("subagent", { agent: "general", description: "sub", prompt: "SLOW say hi" }),
    ),
  );
  assert.equal(turn.status, "completed", turn.error);
  // The parent's turn ended while the subagent ran; that was no result.
  assert.ok(turn.claimed.length > 10);
  assert.ok(!turn.claimed.includes("completed"), "no result while the subagent ran");
  assert.ok(
    p.opencode.provider.requests.some((r) => r.text.includes("<background-result")),
  );
});

test("a cancelled stage leaves no server, shell or terminal process", async (t) => {
  const p = await pipelineApp(t);
  if (!p) return;
  const identity = await p.start(shell("touch started.txt; sleep 6173"), {
    mode: "auto",
  });
  await until(() => p.made("started.txt"), "the tool call to run");
  const turn = turnProcesses(identity.sessionId);
  for (const part of [" serve --stdio", "opencode-pty", "sleep 6173"])
    assert.ok(
      turn.some(({ command }) => command.includes(part)),
      `the turn runs ${part}`,
    );
  const pids = turn.map(({ pid }) => pid);
  await p.app.pipelineDriver.cancel(identity);
  await until(
    () => running(pids).length === 0,
    `no process of the turn; started ${turn.map((x) => x.command).join(" | ")}`,
    20000,
  );
  const outcome = await p.app.pipelineDriver.inspect(identity);
  assert.notEqual(outcome.status, "completed");
});
