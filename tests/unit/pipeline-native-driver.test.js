import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { NativeEventReader } from "../../server/features/pipelines/native-reader.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

const copy = serverMessages.pipelines;
const profiles = serverMessages.pipelineProfiles;
const { NativePipelineDriver } =
  await import("../../server/features/pipelines/native-driver.js").catch(() => ({}));
const identity = {
  sessionId: "session",
  runId: "run",
  nodeId: "node",
  attemptId: "attempt",
  turnId: "turn",
};
test("native driver waits for process exit despite terminal events and reconstructs after restart", async (t) => {
  assert.equal(typeof NativePipelineDriver, "function");
  const dataDir = await fs.mkdtemp(path.join(tmpdir(), "agentpier-native-reader-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, "sessions"));
  const session = {
    id: "session",
    tool: "codex",
    status: "running",
    pipeline: { ...identity, headless: true },
    createdAt: "2026-09-07T00:00:00.000Z",
  };
  const sessions = { get: async () => session };
  const bindings = [];
  const deps = {
    dataDir,
    sessions,
    chat: { initialize: (_session, id) => bindings.push(id) },
  };
  const driver = new NativePipelineDriver(deps);
  const file = path.join(dataDir, "sessions/session.events.jsonl");
  await fs.writeFile(
    file,
    '{"type":"thread.started","thread_id":"native-thread"}\n{"type":"turn.completed","usage":{"input_tokens":12,"output_tokens":3}}\n',
  );
  assert.equal((await driver.inspect(identity)).status, "running");
  session.status = "stopped";
  session.exitCode = 7;
  const restarted = new NativePipelineDriver(deps);
  const outcome = await restarted.inspect(identity);
  assert.equal(outcome.status, "failed");
  assert.equal(outcome.exitCode, 7);
  assert.equal(outcome.nativeId, "native-thread");
  assert.deepEqual(outcome.usage, { inputTokens: 12, outputTokens: 3 });
  assert.equal(bindings.includes("native-thread"), true);
  await assert.rejects(driver.inspect({ ...identity, runId: "another" }), {
    message: copy.sessionOwnershipMismatch,
  });
});
test("frozen account drift blocks launch before any process while key rotation is permitted", async () => {
  assert.equal(typeof NativePipelineDriver, "function");
  const account = {
    id: "account",
    kind: "managed",
    tool: "codex",
    provider: { id: "openrouter", modelId: "a" },
    hasSecret: true,
  };
  const frozen = {
    id: "profile",
    name: "Profile",
    accountSnapshot: {
      id: "account",
      kind: "managed",
      tool: "codex",
      provider: { id: "openrouter", modelId: "a" },
    },
    config: {
      accountId: "account",
      cliTool: "codex",
      models: { default: "" },
      permissions: { mode: "never" },
      prompts: { role: "role" },
    },
  };
  let starts = 0;
  const driver = new NativePipelineDriver({
    dataDir: "/unused",
    accounts: { get: () => account },
    lifecycle: {
      launch: async (body, _login, trusted) => {
        trusted.validateAccount(account);
        starts++;
        return { id: trusted.id, createdAt: "now" };
      },
    },
  });
  await driver.start({
    ...identity,
    profileSnapshot: frozen,
    cwd: "/unused",
    prompt: "task",
  });
  assert.equal(starts, 1);
  account.hasSecret = false;
  await driver.start({
    ...identity,
    profileSnapshot: frozen,
    cwd: "/unused",
    prompt: "task",
  });
  assert.equal(starts, 2);
  account.provider.modelId = "b";
  await assert.rejects(
    driver.start({
      ...identity,
      profileSnapshot: frozen,
      cwd: "/unused",
      prompt: "task",
    }),
    { message: profiles.accountConfigurationChanged },
  );
  assert.equal(starts, 2);
});
test("native activity advances only with new bytes and reconstructs its timestamp from disk", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "agentpier-native-activity-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "sessions"));
  const file = path.join(root, "sessions/s.events.jsonl");
  await fs.writeFile(file, '{"type":"turn.started"}\n');
  const first = new Date("2026-09-07T00:00:00Z"),
    second = new Date("2026-09-07T00:01:00Z");
  await fs.utimes(file, first, first);
  const reader = new NativeEventReader(root);
  assert.equal((await reader.read("s", "codex")).lastActivityAt, first.toISOString());
  await fs.utimes(file, second, second);
  assert.equal((await reader.read("s", "codex")).lastActivityAt, first.toISOString());
  await fs.appendFile(file, '{"type":"turn.completed"}\n');
  await fs.utimes(file, second, second);
  assert.equal((await reader.read("s", "codex")).lastActivityAt, second.toISOString());
  assert.equal(
    (await new NativeEventReader(root).read("s", "codex")).lastActivityAt,
    second.toISOString(),
  );
});
test("malformed appended native events remain errors on repeated reads until replacement", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "agentpier-native-invalid-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "sessions"));
  const file = path.join(root, "sessions/s.events.jsonl");
  await fs.writeFile(file, '{"type":"turn.completed"}\n');
  const reader = new NativeEventReader(root);
  assert.equal((await reader.read("s", "codex")).result, "completed");
  await fs.appendFile(file, '{broken}\n{"type":"turn.completed"}\n');
  for (let poll = 0; poll < 3; poll++)
    await assert.rejects(reader.read("s", "codex"), { message: copy.invalidNativeJsonl });
  await fs.writeFile(
    `${file}.replacement`,
    '{"type":"thread.started","thread_id":"new-thread"}\n',
  );
  await fs.rename(`${file}.replacement`, file);
  const recovered = await reader.read("s", "codex");
  assert.equal(recovered.nativeId, "new-thread");
  assert.equal(recovered.result, undefined);
});

test("central frozen provider, connection and source drift cannot create a native turn", async (t) => {
  const { AccountStore } =
    await import("../../server/features/accounts/account-store.js");
  const { ProviderConnections } =
    await import("../../server/features/providers/provider-connections.js");
  const { PipelineDefinitions } =
    await import("../../server/features/pipelines/pipeline-definitions.js");
  const { ProviderAccess } =
    await import("../../server/features/providers/provider-access.js");
  const root = await fs.mkdtemp(path.join(tmpdir(), "agentpier-frozen-provider-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const connections = new ProviderConnections({ dataDir: root });
  const accounts = new AccountStore({
    dataDir: root,
    home: root,
    providerConnections: connections,
  });
  const source = accounts.create({ name: "Source", tool: "codex" });
  const connection = connections.create({
    name: "Fixture",
    providerId: "openrouter",
    apiKey: "synthetic-key",
  });
  const definitions = new PipelineDefinitions({ dataDir: root, accounts });
  const modelId = accounts.providerCatalog.list({
    providerId: "openrouter",
    tool: "codex",
  })[0].modelId;
  const profile = definitions.saveProfile({
    name: "Fixture",
    enabled: true,
    config: {
      accountId: source.id,
      cliTool: "codex",
      providerConnectionId: connection.id,
      models: { available: [modelId], default: modelId },
      permissions: { mode: "never" },
      run: { autonomous: true },
      prompts: { role: "", kickoff: "Task", params: [] },
    },
  });
  const pipeline = definitions.savePipeline({
    name: "Fixture",
    graph: {
      entry: "work",
      nodes: [{ id: "work", kind: "profile", profileId: profile.id }],
      edges: [],
    },
  });
  const frozen = definitions.snapshot(pipeline.id).profiles[profile.id];
  const access = new ProviderAccess({
    accounts,
    connections,
    providerCatalog: accounts.providerCatalog,
  });
  let starts = 0;
  const driver = new NativePipelineDriver({
    dataDir: root,
    accounts,
    lifecycle: {
      launch: async (body, _login, trusted) => {
        const resolved = access.resolve(body);
        trusted.validateAccount(resolved.account);
        starts++;
        return { id: trusted.id, createdAt: "now" };
      },
    },
  });
  const launch = (snapshot) =>
    driver.start({ ...identity, profileSnapshot: snapshot, cwd: root, prompt: "Task" });
  await launch(frozen);
  assert.equal(starts, 1);
  const changedProvider = structuredClone(frozen);
  changedProvider.providerConnectionSnapshot.providerId = "zai";
  await assert.rejects(launch(changedProvider), {
    message: profiles.providerConfigurationChanged,
  });
  const changedConnection = structuredClone(frozen);
  changedConnection.providerConnectionSnapshot.id = "different";
  await assert.rejects(launch(changedConnection), {
    message: profiles.providerConfigurationChanged,
  });
  const missing = structuredClone(frozen);
  delete missing.providerConnectionSnapshot;
  await assert.rejects(launch(missing), { message: copy.frozenConnectionRequired });
  accounts.update(source.id, { name: "Source", provider: { id: "openrouter", modelId } });
  await assert.rejects(launch(frozen), {
    message: profiles.accountConfigurationChanged,
  });
  assert.equal(starts, 1);
});
// Lines `opencode run --standalone --format json` 2.7.0 printed (a shell call, a
// background subagent, a provider that answers 400).
const recorded = async (name) =>
  (
    await fs.readFile(
      new URL(`../fixtures/opencode2/run-${name}.jsonl`, import.meta.url),
      "utf8",
    )
  )
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const openCodeStates = async (events) => {
  const { reduceNativeEvent } =
    await import("../../server/features/pipelines/native-events.js");
  let state = {};
  return events.map((event) => (state = reduceNativeEvent("opencode", state, event)));
};

test("a recorded OpenCode turn completes on its final step and adds up its usage", async () => {
  const events = await recorded("tool");
  const states = await openCodeStates(events);
  assert.deepEqual(
    states.map((state) => state.result),
    [undefined, undefined, undefined, undefined, undefined, "completed"],
  );
  const state = states.at(-1);
  assert.equal(state.nativeId, events[0].sessionID);
  assert.deepEqual(state.usage, { inputTokens: 24, outputTokens: 6 });
});

test("an OpenCode step's price is summed; an unpriced model has none", async () => {
  const events = await recorded("tool");
  const priced = events.map((event) =>
    event.type === "step_finish"
      ? { ...event, part: { ...event.part, cost: 0.25 } }
      : event,
  );
  assert.equal((await openCodeStates(priced)).at(-1).usage.costUsd, 0.5);
});

// `run` waits for the parent's background work and starts the parent again with its
// result; a stage taken on the step before would be stopped with the work unfinished.
test("an OpenCode turn that waits for a background job completes only by its exit", async () => {
  const events = await recorded("subagent");
  const states = await openCodeStates(events);
  assert.ok(events.some((event) => event.type === "background_wait"));
  assert.ok(states.every((state) => state.result === undefined));
  // The wait can also follow the step that ended the parent's turn.
  const stop = events.findIndex((event) => event.part?.reason === "stop");
  const wait = events.findIndex((event) => event.type === "background_wait");
  const reordered = events.filter((_, at) => at !== wait);
  reordered.splice(reordered.indexOf(events[stop]) + 1, 0, events[wait]);
  const after = await openCodeStates(reordered);
  assert.equal(after[reordered.indexOf(events[wait])].result, undefined);
  assert.equal(after.at(-1).result, undefined);
});

test("a recorded OpenCode failure keeps its text and HTTP status", async () => {
  const events = await recorded("error");
  const state = (await openCodeStates(events)).at(-1);
  assert.equal(state.result, "failed");
  assert.equal(state.error, "scripted 400");
  assert.equal(state.errorCode, 400);
});
test("a running native turn exposes its observed terminal event", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(tmpdir(), "agentpier-native-running-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dataDir, "sessions"));
  const session = {
    id: "session",
    tool: "opencode",
    status: "running",
    pipeline: { ...identity, headless: true },
    createdAt: "2026-09-07T00:00:00.000Z",
  };
  const driver = new NativePipelineDriver({
    dataDir,
    sessions: { get: async () => session },
  });
  const file = path.join(dataDir, "sessions/session.events.jsonl");
  await fs.writeFile(file, '{"type":"step_start","sessionID":"ses"}\n');
  assert.equal((await driver.inspect(identity)).nativeResult, null);
  await fs.appendFile(
    file,
    '{"type":"step_finish","sessionID":"ses","part":{"reason":"stop"}}\n{"type":"text"',
  );
  assert.equal((await driver.inspect(identity)).nativeResult, null);
  await fs.appendFile(file, "}\n");
  const running = await driver.inspect(identity);
  assert.equal(running.status, "running");
  assert.equal(running.nativeResult, "completed");
});

test("finishing a turn whose launcher already exited keeps its tmux session", async (t) => {
  const dataDir = await fs.mkdtemp(path.join(tmpdir(), "agentpier-native-finish-"));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const stopped = [];
  const driver = new NativePipelineDriver({
    dataDir,
    sessions: {
      // tmux 3.4 reports a dead pane before it has reaped the exit status.
      get: async () => ({
        id: "session",
        status: "running",
        pipeline: { ...identity, headless: true },
      }),
      target: (id) => `agentpier-${id}`,
      tmux: async () => "1|4242\n",
      stop: async (id) => stopped.push(id),
    },
  });
  await driver.finish(identity);
  assert.deepEqual(stopped, []);
});

test("a pipeline turn's CLI gets its run, stage, ports and browser session", async () => {
  const account = { id: "account", kind: "local", tool: "codex", hasSecret: true };
  const profileSnapshot = {
    id: "profile",
    name: "Tester",
    accountSnapshot: { id: "account", kind: "local", tool: "codex" },
    config: {
      accountId: "account",
      cliTool: "codex",
      models: { default: "" },
      permissions: { mode: "never" },
      prompts: { role: "" },
    },
  };
  let launched;
  const driver = new NativePipelineDriver({
    dataDir: "/unused",
    accounts: { get: () => account },
    lifecycle: {
      launch: async (_body, _login, trusted) => {
        launched = await trusted.transformLaunch({
          id: trusted.id,
          launch: { command: "/fixture/codex", args: [], env: { KEEP: "yes" } },
        });
        return { id: trusted.id, createdAt: "now" };
      },
    },
  });
  await driver.start({
    ...identity,
    profileSnapshot,
    cwd: "/unused",
    prompt: "task",
    ports: { base: 20110, count: 3 },
  });
  assert.equal(launched.env.KEEP, "yes");
  assert.equal(launched.env.AGENTRUNNER_SANDBOX, "none");
  assert.equal(launched.env.AGENTPIER_RUN_ID, "run");
  assert.equal(launched.env.AGENTPIER_STAGE_ID, "node");
  assert.equal(launched.env.AGENTPIER_PORT, "20110");
  assert.equal(launched.env.AGENTPIER_PORT_COUNT, "3");
  assert.equal(launched.env.AGENTPIER_BROWSER_SESSION, "agentpier-run-node");
});
