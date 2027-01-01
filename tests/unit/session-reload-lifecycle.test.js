import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SecretStore } from "../../server/features/secrets/secret-store.js";
import { SessionSecrets } from "../../server/features/secrets/session-secrets.js";
import { SECRETS_FILE_ENV } from "../../server/features/secrets/secrets-hint.js";
import { createReloadLifecycle } from "../../server/application/session-reload-lifecycle.js";
import { NonoSandbox } from "../../server/features/nono/nono-launch.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { codexSandboxArguments } from "../../server/lib/sandbox.js";
import { McpServerStore } from "../../server/features/mcp-servers/mcp-server-store.js";
import { SessionToolAccess } from "../../server/features/tools/session-tool-access.js";

const reload = serverMessages.sessionReload;

function fixture() {
  const calls = [];
  const account = { id: "account", tool: "claude" };
  const session = {
    id: "session",
    status: "running",
    tool: "claude",
    accountId: "account",
    cwd: "/tmp",
    nativeModelId: "claude-sonnet-4-6",
    attachments: { directory: "/tmp/attachments" },
    agentbus: { enabled: false },
    reload: { mode: "now", interrupt: true },
  };
  const services = {
    accounts: {
      get: () => account,
      verifyEndpointTarget: async () => {},
      prepareData: async (id) => calls.push(["prepareData", id]),
      command: (_id, _tools, _login, _mode, opts) => {
        calls.push(["command", opts]);
        return { command: "/bin/sh", args: ["--model", opts.modelId], env: {} };
      },
    },
    tools: () => [{ id: "claude", path: "/bin/sh", installed: true }],
    history: {
      readCodexModels: async () => [{ modelId: "gpt-6", label: "GPT-6" }],
      readReloadContext: async (_session, id) => {
        assert.equal(id, "native-exact");
        return { observability: { context: { modelId: "claude-opus-4-6" } } };
      },
    },
    models: { read: async () => ({ currentModel: "Opus 4.6" }) },
    sessions: {
      replace: async (_id, fn) => {
        calls.push(["stop"]);
        return fn(session);
      },
    },
  };
  for (const key of [
    "github",
    "agentbus",
    "memoryIntegration",
    "bindings",
    "requests",
    "sshIntegration",
  ])
    services[key] = {
      prepare: async (input) => {
        calls.push([key, input]);
        return input.launch;
      },
      discard: async () => {
        calls.push([key + " discard"]);
      },
    };
  services.nonoSandbox = {
    prepare: async ({ launch }) => {
      calls.push(["nonoSandbox"]);
      return launch;
    },
  };
  return { ...createReloadLifecycle(services), services, calls, session };
}
test("reload preflight verifies exact native history and keeps current model; restart rotates all integrations after stop", async () => {
  const f = fixture();
  const plan = await f.prepareReload(f.session, "native-exact");
  assert.equal(
    f.calls.some(([name]) => name === "stop"),
    false,
  );
  assert.equal(plan.launch.args.includes("claude-opus-4-6"), true);
  const launch = await f.restartReload(f.session, plan);
  assert.equal(launch.args.includes("--session-id"), false);
  assert.deepEqual(launch.args.slice(-4), [
    "--settings",
    '{"permissions":{"additionalDirectories":["/tmp/attachments"]}}',
    "--resume",
    "native-exact",
  ]);
  assert.equal(f.calls.find(([key]) => key === "agentbus")[1].enabled, false);
  assert.equal(f.calls.find(([key]) => key === "bindings")[1].replace, true);
  assert.ok(
    f.calls.findIndex(([key]) => key === "stop") <
      f.calls.findIndex(([key]) => key === "sshIntegration"),
  );
  // The data is prepared once the old CLI has ended, not with the launch.
  assert.equal(f.calls.find(([key]) => key === "command")[1].dataLater, true);
  assert.ok(
    f.calls.findIndex(([key]) => key === "stop") <
      f.calls.findIndex(([key]) => key === "prepareData"),
  );
});
test("history failure cannot stop a running process", async () => {
  const f = fixture();
  f.services.history.readReloadContext = async () => {
    throw Error("unavailable");
  };
  await assert.rejects(f.prepareReload(f.session, "native-exact"));
  assert.equal(f.calls.length, 0);
});

test("changing the native conversation after preflight leaves the old process untouched", async () => {
  const f = fixture();
  f.services.bindings.resolve = async () => ({ id: "different-native" });
  f.services.sessions.replace = async (_id, _prepare, beforeStop) => {
    await beforeStop({ ...f.session, status: "running" }, async () => "");
    assert.fail("Must not reach process stop");
  };
  const plan = await f.prepareReload(f.session, "native-exact");
  await assert.rejects(f.restartReload(f.session, plan), {
    message: reload.conversationChangedBeforeReload,
  });
  assert.equal(
    f.calls.some(([key]) => key.endsWith("discard")),
    false,
  );
});

test("a live model display name is launched, not the older model of the last response", async () => {
  const f = fixture();
  f.services.history.readReloadContext = async () => ({
    observability: { context: { modelId: "claude-sonnet-4-6" } },
  });
  const plan = await f.prepareReload(f.session, "native-exact");
  assert.deepEqual(f.calls.find(([key]) => key === "command")[1], {
    modelId: "claude-opus-4-6",
    ownSshAgent: true,
    modelHolder: "model:session:session",
    dataLater: true,
  });
  assert.equal(plan.modelFallback, null);
  assert.equal(plan.launch.nativeModelId, "claude-opus-4-6");
});

test("Claude Code 2.1.322's own names reload: Fable 5.2, and Sonnet 5.5 right after /model", async () => {
  for (const [screenModel, observed, expected] of [
    ["Fable 5.2", "claude-fable-5-2", "claude-fable-5-2"],
    ["Sonnet 5.5", "claude-fable-5-2", "claude-sonnet-5-5"],
    ["Fable 5.2", undefined, "claude-fable-5-2"],
  ]) {
    const f = fixture();
    f.session.nativeModelId = undefined;
    f.services.models.read = async () => ({ currentModel: screenModel });
    f.services.history.readReloadContext = async () => ({
      observability: { context: { modelId: observed } },
    });
    const plan = await f.prepareReload(f.session, "native-exact");
    assert.deepEqual(f.calls.find(([key]) => key === "command")[1], {
      modelId: expected,
      ownSshAgent: true,
      modelHolder: "model:session:session",
      dataLater: true,
    });
    assert.equal(plan.modelFallback, null);
  }
});

test("a model name that cannot be mapped reloads with the launch model and says so", async () => {
  const f = fixture();
  f.services.models.read = async () => ({ currentModel: "Mythos Preview" });
  const plan = await f.prepareReload(f.session, "native-exact");
  // The session's launch model, never the model of the last response.
  assert.deepEqual(f.calls.find(([key]) => key === "command")[1], {
    modelId: "claude-sonnet-4-6",
    ownSshAgent: true,
    modelHolder: "model:session:session",
    dataLater: true,
  });
  assert.deepEqual(plan.modelFallback, {
    displayed: "Mythos Preview",
    modelId: "claude-sonnet-4-6",
  });

  const bare = fixture();
  bare.session.nativeModelId = undefined;
  bare.services.models.read = async () => ({ currentModel: "Mythos Preview" });
  const defaulted = await bare.prepareReload(bare.session, "native-exact");
  assert.deepEqual(bare.calls.find(([key]) => key === "command")[1], {
    modelId: undefined,
    ownSshAgent: true,
    modelHolder: "model:session:session",
    dataLater: true,
  });
  assert.deepEqual(defaulted.modelFallback, {
    displayed: "Mythos Preview",
    modelId: null,
  });
});

test("a model change after preflight leaves the running process untouched", async () => {
  const f = fixture();
  f.services.bindings.resolve = async () => ({ id: "native-exact" });
  f.services.sessions.replace = async (_id, _prepare, beforeStop) => {
    await beforeStop(f.session, async () => "Sonnet 4.6 · Claude API");
    assert.fail("Must not reach process stop");
  };
  const plan = await f.prepareReload(f.session, "native-exact");
  await assert.rejects(f.restartReload(f.session, plan), {
    message: reload.modelChangedBeforeReload,
  });
  assert.equal(
    f.calls.some(([key]) => key.endsWith("discard")),
    false,
  );
});

test("Codex reload launches the displayed exact model with its explicit reasoning effort", async () => {
  const f = fixture();
  f.session.tool = "codex";
  f.services.accounts.get().tool = "codex";
  f.services.models.read = async () => ({ currentModel: "gpt-6 high effort" });
  const plan = await f.prepareReload(f.session, "native-exact");
  assert.deepEqual(plan.launch.args.slice(0, 4), [
    "--model",
    "gpt-6",
    "-c",
    'model_reasoning_effort="high"',
  ]);
  assert.deepEqual(plan.launch.args.slice(-2), ["resume", "native-exact"]);
});

test("Codex reload keeps GPT-6.3-Astra's persistent reasoning level", async () => {
  const f = fixture();
  f.session.tool = "codex";
  f.services.accounts.get().tool = "codex";
  f.services.history.readCodexModels = async () => [
    { modelId: "gpt-6.3-astra", label: "GPT-6.3-Astra" },
  ];
  // Codex 0.180.0's footer (codex-0180-composer-persistent.ansi); model/list keeps
  // the hyphen.
  f.services.models.read = async () => ({ currentModel: "GPT-6.3 Astra persistent" });
  const plan = await f.prepareReload(f.session, "native-exact");
  assert.deepEqual(plan.launch.args.slice(0, 4), [
    "--model",
    "gpt-6.3-astra",
    "-c",
    'model_reasoning_effort="persistent"',
  ]);
});

test("Codex reload preserves attachment roots with a writable sandbox except in YOLO mode", async () => {
  for (const launchMode of ["default", "yolo"]) {
    const f = fixture();
    f.session.tool = "codex";
    f.session.launchMode = launchMode;
    f.services.accounts.get().tool = "codex";
    f.services.models.read = async () => ({ currentModel: "gpt-6" });
    f.services.accounts.command = (_id, _binaries, _login, mode) => ({
      command: "/bin/sh",
      args: mode === "yolo" ? ["--yolo"] : [],
      env: {},
      launchMode: mode,
    });
    const { launch } = await f.prepareReload(f.session, "native-exact");
    const directoryIndex = launch.args.indexOf("--add-dir");
    assert.equal(launch.args[directoryIndex + 1], f.session.attachments.directory);
    assert.equal(
      launch.args.includes('sandbox_mode="workspace-write"'),
      launchMode === "default",
    );
    assert.equal(launch.args.includes("--yolo"), launchMode === "yolo");
    assert.deepEqual(launch.args.slice(-2), ["resume", "native-exact"]);
  }
});

test("a reloaded sandboxed session comes back wrapped in nono, with resume flags still reaching the CLI", async () => {
  const f = fixture();
  f.session.sandbox = { profile: "claude-default" };
  const nono = "/opt/homebrew/bin/nono";
  f.services.nonoSandbox = new NonoSandbox({
    detect: () => [{ id: "nono", installed: true, path: nono }],
    readProfiles: async () => ["claude-default"],
  });
  const plan = await f.prepareReload(f.session, "native-exact");
  const launch = await f.restartReload(f.session, plan);
  assert.equal(launch.command, nono);
  const separator = launch.args.indexOf("--");
  assert.ok(separator > 0, "the separator must be present");
  // Nothing before the separator is a CLI flag the resume guard would look for.
  assert.deepEqual(
    launch.args
      .slice(0, separator)
      .filter((value) =>
        [
          "--session-id",
          "--resume",
          "resume",
          "--session",
          "--continue",
          "--last",
        ].includes(value),
      ),
    [],
  );
  // Everything the CLI needs, including the appended resume flags, survives
  // after the separator, in order, so nono cannot consume it.
  assert.deepEqual(launch.args.slice(separator + 1), [
    "/bin/sh",
    "--model",
    "claude-opus-4-6",
    "--settings",
    '{"permissions":{"additionalDirectories":["/tmp/attachments"]}}',
    "--resume",
    "native-exact",
  ]);
});

test("a sandbox nono refuses is found before the running CLI is stopped", async () => {
  const f = fixture();
  f.session.sandbox = { profile: "claude-default" };
  f.session.status = "running";
  const asked = [];
  f.services.nonoSandbox.check = async (input) => {
    asked.push(input);
    throw Object.assign(Error("refused"), { code: "SANDBOX_REFUSED" });
  };
  let stopped = false;
  f.services.sessions.replace = async (_id, _prepare, beforeStop) => {
    await beforeStop(
      f.session,
      async () => "",
      async () => [],
    );
    stopped = true;
  };
  f.services.bindings.resolve = async () => ({ id: "native-exact" });
  const plan = await f.prepareReload(f.session, "native-exact");
  await assert.rejects(f.restartReload(f.session, plan), { code: "SANDBOX_REFUSED" });
  assert.equal(stopped, false);
  const [{ env, ...input }] = asked;
  assert.deepEqual(input, {
    id: "session",
    profile: "claude-default",
    cwd: f.session.cwd,
    grants: plan.launch.sandboxGrants,
  });
  assert.equal(env, plan.launch.env);
  // Nothing is asked for a session without a sandbox.
  f.session.sandbox = { profile: null };
  await f.restartReload(f.session, plan);
  assert.equal(asked.length, 1);
});

test("a sandboxed reload marks the account it starts on", async () => {
  const f = fixture();
  const record = { id: "account" };
  Object.assign(f.services.accounts, {
    accounts: [record],
    profile: () => os.tmpdir(),
    save: () => {},
  });
  const plan = await f.prepareReload(f.session, "native-exact");
  await f.restartReload(f.session, plan);
  assert.equal(record.sandboxedAt, undefined);
  f.session.sandbox = { profile: "mine" };
  await f.restartReload(f.session, plan);
  assert.ok(record.sandboxedAt);
});

test("a reloaded session without a sandbox profile is not wrapped in nono", async () => {
  const f = fixture();
  f.services.nonoSandbox = new NonoSandbox({
    detect: () => {
      throw new Error("nono must not be detected for an unsandboxed reload");
    },
  });
  const plan = await f.prepareReload(f.session, "native-exact");
  const launch = await f.restartReload(f.session, plan);
  assert.equal(launch.command, "/bin/sh");
  assert.deepEqual(launch.args.slice(-2), ["--resume", "native-exact"]);
});

test("a refused endpoint target stops the reload before the launch command is built", async () => {
  const f = fixture();
  let built = false;
  f.services.accounts.command = () => {
    built = true;
    return { command: "/bin/sh", args: [], env: {} };
  };
  f.services.accounts.verifyEndpointTarget = async () => {
    throw Object.assign(Error("refused"), { status: 400 });
  };
  await assert.rejects(f.prepareReload(f.session, "native-exact"), { status: 400 });
  assert.equal(built, false);
});

test("Codex reload maps the live provider label before rebuilding the launch", async () => {
  const f = fixture();
  f.session.tool = "codex";
  f.services.accounts.get().tool = "codex";
  f.session.provider = {
    id: "endpoint",
    label: "GPT Custom",
    requestedModelId: "Vendor/Model",
    cliModelId: "Vendor/Model",
  };
  f.services.models.read = async () => ({ currentModel: "GPT Custom max" });
  f.services.history.readCodexModels = async () => [];
  f.services.accounts.command = (_id, _tools, _login, _mode, opts) => {
    f.calls.push(["command", opts]);
    return {
      command: "/bin/sh",
      args: ["--model", opts.modelId],
      env: {},
      provider: f.session.provider,
    };
  };
  const plan = await f.prepareReload(f.session, "native-exact");
  assert.deepEqual(plan.launch.args.slice(0, 4), [
    "--model",
    "Vendor/Model",
    "-c",
    'model_reasoning_effort="max"',
  ]);
});

test("reload relaunches a skip-permissions Claude session in the same launch mode", async () => {
  const f = fixture();
  const modes = [];
  const command = f.services.accounts.command;
  f.services.accounts.command = (id, tools, login, mode, opts) => {
    modes.push([login, mode]);
    return command(id, tools, login, mode, opts);
  };
  f.session.launchMode = "bypass";
  const plan = await f.prepareReload(f.session, "native-exact");
  await f.restartReload(f.session, plan);
  assert.deepEqual(modes, [[false, "bypass"]]);
});

test("a reload reuses the permission arguments stored at launch, once", async () => {
  const f = fixture();
  f.services.accounts.get = () => ({ id: "account", tool: "codex" });
  f.services.models.read = async () => null;
  const permissionArgs = [
    "-c",
    'approval_policy="untrusted"',
    ...codexSandboxArguments(),
  ];
  const session = { ...f.session, tool: "codex", permissionArgs };
  const plan = await f.prepareReload(session, "native-exact");
  const args = plan.launch.args;
  assert.deepEqual(
    args.slice(args.indexOf("-c"), args.indexOf("-c") + 4),
    permissionArgs,
  );
  assert.equal(args.filter((arg) => arg === codexSandboxArguments()[1]).length, 1);
  assert.deepEqual(args.slice(-2), ["resume", "native-exact"]);
  // A record from before the arguments were stored keeps its launch mode alone.
  const legacy = await f.prepareReload(
    { ...session, permissionArgs: undefined },
    "native-exact",
  );
  assert.equal(
    legacy.launch.args.some((arg) => arg.startsWith("approval_policy=")),
    false,
  );
});

test("a reloaded session keeps its secrets file, variable and grant", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "reload-secrets-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new SecretStore({ dataDir });
  t.after(() => store.close());
  const kept = store.create({ name: "KEPT", value: "kept-value" }, { kind: "owner" });
  const gone = store.create({ name: "GONE", value: "gone-value" }, { kind: "owner" });
  const f = fixture();
  f.session.secrets = { projectId: "P", assignedIds: [kept.id, gone.id] };
  store.remove(gone.id, { kind: "owner" });
  f.services.sessionSecrets = new SessionSecrets({ dataDir, store, sessions: {} });
  let final;
  f.services.nonoSandbox.prepare = async ({ launch }) => (final = launch);
  const plan = await f.prepareReload(f.session, "native-exact");
  await f.restartReload(f.session, plan);
  const file = f.services.sessionSecrets.file("session");
  assert.equal(final.env[SECRETS_FILE_ENV], file);
  // The project comes from the reloaded launch (here: its folder), not the record.
  assert.deepEqual(final.secrets.assignedIds, [kept.id]);
  assert.equal(typeof final.secrets.projectId, "string");
  assert.ok(
    final.sandboxGrants.some((g) => g.access === "read" && g.path === path.dirname(file)),
  );
  assert.equal(fs.readFileSync(file, "utf8").includes("KEPT='kept-value'"), true);
  assert.equal(JSON.stringify(final).includes("kept-value"), false);
});

test("reload prepares the session's agent after the SSH tools and before secrets", async () => {
  const f = fixture();
  const sshTools = { enabled: true };
  f.services.sshIntegration.prepare = async (input) => {
    f.calls.push(["sshIntegration", input]);
    return { ...input.launch, sshTools };
  };
  f.services.sessionSecrets = {
    assigned: () => [],
    prepare: async ({ launch }) => {
      f.calls.push(["sessionSecrets"]);
      return launch;
    },
  };
  const generation = "0b7c2f8e-58bf-467b-b983-95a250cf2c3a";
  const socketPath = "/tmp/aph-x/agent.sock";
  f.services.sshAgents = {
    prepare: async (input) => {
      f.calls.push(["sshAgents", input]);
      return { ...input.launch, sshAgent: { enabled: true, generation } };
    },
    launchDetails: () => ({
      configPath: "/agents/session/ssh_config",
      binDir: "/agents/session/bin",
      socketPath,
      grants: [{ access: "socket", path: socketPath }],
    }),
    discard: async () => f.calls.push(["sshAgents discard"]),
  };
  let final;
  f.services.nonoSandbox.prepare = async ({ launch }) => (final = launch);
  const plan = await f.prepareReload(f.session, "native-exact");
  await f.restartReload(f.session, plan);
  const names = f.calls.map(([name]) => name);
  assert.deepEqual(
    names.filter((name) =>
      ["sshIntegration", "sshAgents", "sessionSecrets", "sshAgents discard"].includes(
        name,
      ),
    ),
    ["sshIntegration", "sshAgents", "sessionSecrets"],
  );
  const input = f.calls.find(([name]) => name === "sshAgents")[1];
  assert.equal(input.id, "session");
  assert.equal(input.account.tool, "claude");
  assert.equal(input.launch.sshTools, sshTools);
  assert.deepEqual(final.sshAgent, { enabled: true, generation });
  assert.equal(final.env.AGENTPIER_SSH_AUTH_SOCK, socketPath);
  assert.ok(
    final.sandboxGrants.some((g) => g.access === "socket" && g.path === socketPath),
  );
});

test("a reload without an agent retires the previous listener", async () => {
  const f = fixture();
  f.services.sshAgents = {
    prepare: async (input) => input.launch,
    launchDetails: () => ({ socketPath: "/tmp/old.sock" }),
    discard: async (id) => f.calls.push(["sshAgents discard", id]),
  };
  const plan = await f.prepareReload(f.session, "native-exact");
  const launch = await f.restartReload(f.session, plan);
  assert.deepEqual(
    f.calls.filter(([name]) => name === "sshAgents discard"),
    [["sshAgents discard", "session"]],
  );
  assert.equal(launch.sshAgent, undefined);
});

test("a reload attaches REA as granted at the restart and drops it when ungranted", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "reload-tools-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const servers = new McpServerStore({ dataDir });
  t.after(() => servers.close());
  servers.create(
    { name: "rea", transport: "stdio", command: process.execPath, args: ["-e", ""] },
    { managed: { tool: "rea" } },
  );
  const f = fixture();
  f.services.sessionTools = new SessionToolAccess({ dataDir, servers, warn: () => {} });
  let final;
  f.services.nonoSandbox.prepare = async ({ launch }) => (final = launch);
  // The grant saved under the lock wins over the record the reload was planned with:
  // a switch changed while the reload was requested is not lost.
  let stored = { ...f.session, toolAccess: ["rea"] };
  f.services.sessions.replace = async (_id, prepare) => prepare(stored);
  const plan = await f.prepareReload(f.session, "native-exact");
  await f.restartReload(f.session, plan);
  assert.deepEqual(final.toolAccess, ["rea"]);
  const plugin = final.args[final.args.indexOf("--plugin-dir") + 1];
  assert.ok(fs.existsSync(path.join(plugin, ".mcp.json")));
  // Switched off before the next reload: nothing attached, the spec folder is gone.
  stored = { ...f.session, toolAccess: undefined };
  f.session.toolAccess = ["rea"];
  await f.restartReload(f.session, await f.prepareReload(f.session, "native-exact"));
  assert.equal(final.args.includes("--plugin-dir"), false);
  assert.equal(final.toolAccess, undefined);
  assert.equal(fs.existsSync(f.services.sessionTools.folder("session")), false);
});

test("an OpenCode reload is refused before the stop when its data cannot be copied", async () => {
  const f = fixture();
  Object.assign(f.session, { tool: "opencode" });
  f.services.accounts.get = () => ({ id: "account", tool: "opencode" });
  f.services.accounts.environment = () => ({});
  f.services.tools = () => [{ id: "opencode", path: "/bin/sh", installed: true }];
  f.services.sessions.list = async () => [
    f.session,
    { id: "other", accountId: "account", status: "running" },
  ];
  const asked = [];
  f.services.accounts.prepareData = async (id, command, env, options) => {
    asked.push([id, command, options.check]);
    throw new Error("in use");
  };
  await assert.rejects(f.prepareReload(f.session, "native-exact"), /in use/);
  assert.deepEqual(asked, [["account", "/bin/sh", { others: true, running: true }]]);
  assert.equal(
    f.calls.some(([name]) => name === "stop" || name === "command"),
    false,
  );
});

test("a session of no coding CLI is refused as that, without a data check", async () => {
  const f = fixture();
  Object.assign(f.session, { tool: "shell" });
  f.services.accounts.get = () => ({ id: "account", tool: "shell" });
  f.services.accounts.command = async () => ({ command: "/bin/sh", args: [], env: {} });
  f.services.tools = () => [{ id: "shell", path: "/bin/sh", installed: true }];
  await assert.rejects(f.prepareReload(f.session, "native-exact"), {
    message: reload.notReloadable,
  });
  assert.equal(
    f.calls.some(([name]) => name === "prepareData" || name === "stop"),
    false,
  );
});

test("an OpenCode reload launches the shown model by its connection's id and checks it again", async () => {
  const f = fixture();
  const session = { ...f.session, tool: "opencode", attachments: null };
  session.provider = { id: "hub", providerId: "hub", cliModelId: "hub/vendor/first" };
  f.services.accounts.get = () => ({ id: "account", tool: "opencode" });
  f.services.tools = () => [];
  const { command } = f.services.accounts;
  f.services.accounts.command = async (...args) => ({
    ...(await command(...args)),
    provider: { id: "hub", providerId: "hub" },
  });
  let shown = "hub/vendor/second#high";
  f.services.models = {
    read: async () => ({ currentModel: shown, currentSource: "cli" }),
    shown: async () => shown,
  };
  const plan = await f.prepareReload(session, "native-exact");
  assert.equal(f.calls.find(([key]) => key === "command")[1].modelId, "vendor/second");
  assert.equal(plan.modelFallback, null);

  f.services.bindings.resolve = async () => ({ id: "native-exact" });
  f.services.sessions.replace = async (_id, _prepare, beforeStop) => {
    await beforeStop(
      { ...session, status: "running" },
      async () => "",
      async () => [],
    );
    assert.fail("Must not reach process stop");
  };
  shown = "hub/vendor/third";
  await assert.rejects(f.restartReload(session, plan), {
    message: reload.modelChangedBeforeReload,
  });
});

test("an OpenCode reload does not pin the default model, but sees a choice made meanwhile", async () => {
  const f = fixture();
  const session = { ...f.session, tool: "opencode", attachments: null };
  session.nativeModelId = undefined;
  f.services.accounts.get = () => ({ id: "account", tool: "opencode" });
  f.services.tools = () => [];
  let chosen = null;
  f.services.models = {
    read: async () => ({
      currentModel: "opencode/still-loading",
      currentSource: "cli",
      isDefault: true,
    }),
    shown: async () => chosen,
  };
  const plan = await f.prepareReload(session, "native-exact");
  assert.equal(f.calls.find(([key]) => key === "command")[1].modelId, undefined);
  assert.equal(plan.launch.nativeModelId, undefined);
  assert.equal(plan.modelFallback, null);

  f.services.bindings.resolve = async () => ({ id: "native-exact" });
  const checked = new Error("every check before the stop passed");
  f.services.sessions.replace = async (_id, _prepare, beforeStop) => {
    await beforeStop(
      { ...session, status: "running" },
      async () => "",
      async () => [],
    );
    throw checked;
  };
  const interrupting = { ...session, reload: { interrupt: true } };
  await assert.rejects(f.restartReload(interrupting, plan), checked);
  chosen = "spike/two";
  await assert.rejects(f.restartReload(interrupting, plan), {
    message: reload.modelChangedBeforeReload,
  });
});
