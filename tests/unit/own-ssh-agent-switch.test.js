import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanEnvironment } from "../../server/lib/clean-environment.js";
import { createSessionLifecycle } from "../../server/application/session-lifecycle.js";
import { createReloadLifecycle } from "../../server/application/session-reload-lifecycle.js";
import {
  prepareSessionSshAgent,
  withAgentEnvironment,
} from "../../server/features/ssh/ssh-agent-launch.js";
import { Preferences } from "../../server/features/settings/preferences.js";

const OWNER = "/owner/agent.sock";
const folder = "/data/ssh-agents/s1";
const details = {
  folder,
  configPath: `${folder}/ssh_config`,
  binDir: `${folder}/bin`,
  socketPath: "/home/u/.agentpier-ssh/abcd1234/token/agent.sock",
  binaries: { ssh: "/usr/bin/ssh" },
  generation: "0b7c2f8e-58bf-467b-b983-95a250cf2c3a",
  grants: [],
};
const sshAgent = { enabled: true, generation: details.generation, token: "t" };
const base = () => ({ command: "/bin/sh", args: [], env: { PATH: "/usr/bin" } });

// The service as it is: the owner's socket is part of the account environment.
const ownerLaunch = () => ({
  command: "/bin/sh",
  args: [],
  env: { PATH: "/usr/bin", SSH_AUTH_SOCK: OWNER },
});

function agentStub({ withAgent }) {
  return {
    prepare: async (input) => (withAgent ? { ...input.launch, sshAgent } : input.launch),
    launchDetails: () => (withAgent ? details : null),
    discard: async () => {},
    sync: async () => "written",
  };
}

function launchFixture({ own, withAgent }) {
  const created = [];
  const commandOptions = [];
  const services = {
    config: { home: "/tmp", dataDir: "/tmp" },
    accounts: {
      verifyEndpointTarget: async () => {},
      prepareData: async () => {},
      command: (_id, _tools, _login, _mode, options) => {
        commandOptions.push(options);
        return options.ownSshAgent === false ? base() : ownerLaunch();
      },
    },
    providerAccess: {
      resolve: () => ({ account: { id: "account", tool: "codex", name: "test" } }),
    },
    preferences: {
      get: () => ({
        defaultCwd: "/tmp",
        ...(own === undefined ? {} : { sessionsUseOwnSshAgent: own }),
      }),
    },
    tools: () => [],
    directory: async (x) => x,
    sessions: {
      list: async () => [],
      create: async (options) => {
        created.push(options);
        return { ...options, status: "running" };
      },
      stop: async () => {},
      remove: async () => {},
    },
    sshSessions: { validate: (ids) => ids, set: async () => {}, discard: () => {} },
    sshIntegration: { prepare: async ({ launch }) => launch, discard: async () => {} },
    sessionSecrets: {
      validate: () => [],
      prepare: async ({ launch }) => launch,
      sync: async () => {},
      discard: () => {},
    },
    sshAgents: agentStub({ withAgent }),
  };
  for (const key of [
    "github",
    "agentbus",
    "memoryIntegration",
    "bindings",
    "requests",
    "nonoSandbox",
  ])
    services[key] = { prepare: async ({ launch }) => launch, discard: async () => {} };
  return { created, commandOptions, ...createSessionLifecycle(services) };
}

test("on: a session keeps the owner's SSH_AUTH_SOCK", async () => {
  const f = launchFixture({ own: true, withAgent: false });
  await f.launch({}, false, { id: "s1" });
  assert.equal(f.created[0].env.SSH_AUTH_SOCK, OWNER);
  assert.notEqual(f.commandOptions[0].ownSshAgent, false);
  // With a session agent the owner's socket still wins, as before the switch.
  const agent = launchFixture({ own: true, withAgent: true });
  await agent.launch({}, false, { id: "s2" });
  assert.equal(agent.created[0].env.SSH_AUTH_SOCK, OWNER);
  assert.equal(agent.created[0].env.AGENTPIER_SSH_AUTH_SOCK, details.socketPath);
});

test("off: a session with SSH hosts gets the session agent's socket", async () => {
  const f = launchFixture({ own: false, withAgent: true });
  await f.launch({}, false, { id: "s1" });
  assert.equal(f.commandOptions[0].ownSshAgent, false);
  assert.equal(f.created[0].env.SSH_AUTH_SOCK, details.socketPath);
});

test("off: a session without SSH hosts has no SSH_AUTH_SOCK", async () => {
  const f = launchFixture({ own: false, withAgent: false });
  await f.launch({}, false, { id: "s1" });
  assert.equal(f.created[0].env.SSH_AUTH_SOCK, undefined);
  assert.equal("SSH_AUTH_SOCK" in f.created[0].env, false);
});

test("the default is on", async () => {
  // A preferences object without the key (an existing file) behaves as on.
  const f = launchFixture({ own: undefined, withAgent: false });
  await f.launch({}, false, { id: "s1" });
  assert.equal(f.created[0].env.SSH_AUTH_SOCK, OWNER);
  assert.notEqual(f.commandOptions[0].ownSshAgent, false);
  assert.equal(cleanEnvironment({ SSH_AUTH_SOCK: OWNER }).SSH_AUTH_SOCK, OWNER);
  assert.equal(
    cleanEnvironment({ SSH_AUTH_SOCK: OWNER }, { ownSshAgent: true }).SSH_AUTH_SOCK,
    OWNER,
  );
  const unchanged = prepareSessionSshAgent(null, { id: "s", launch: ownerLaunch() });
  assert.equal((await unchanged).env.SSH_AUTH_SOCK, OWNER);
  const inherited = { PATH: "/usr/bin", SSH_AUTH_SOCK: OWNER };
  const env = withAgentEnvironment(base(), details, { tool: "codex", inherited }).env;
  assert.equal(env.SSH_AUTH_SOCK, undefined);
});

test("cleanEnvironment withholds SSH_AUTH_SOCK only on request", () => {
  const source = { PATH: "/usr/bin", HOME: "/h", SSH_AUTH_SOCK: OWNER };
  assert.equal(cleanEnvironment(source, { ownSshAgent: false }).SSH_AUTH_SOCK, undefined);
  assert.equal(cleanEnvironment(source, { ownSshAgent: false }).PATH, "/usr/bin");
});

test("withAgentEnvironment replaces any other socket when the owner's agent is off", () => {
  const launch = ownerLaunch();
  const env = withAgentEnvironment(launch, details, {
    tool: "claude",
    inherited: { PATH: "/usr/bin", SSH_AUTH_SOCK: OWNER },
    ownSshAgent: false,
  }).env;
  assert.equal(env.SSH_AUTH_SOCK, details.socketPath);
});

test("a non-session caller (tool installer) still gets the owner's socket with the switch off", async (t) => {
  const previous = process.env.SSH_AUTH_SOCK;
  t.after(() => {
    if (previous === undefined) delete process.env.SSH_AUTH_SOCK;
    else process.env.SSH_AUTH_SOCK = previous;
  });
  process.env.SSH_AUTH_SOCK = OWNER;
  // The installers call cleanEnvironment() with no options; the switch is a
  // session-launch option and never a process-wide state.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-agent-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const prefs = new Preferences({ dataDir: dir, home: dir });
  await prefs.update({ sessionsUseOwnSshAgent: false });
  assert.equal(cleanEnvironment().SSH_AUTH_SOCK, OWNER);
});

// A reload: the plan was built before the switch moved, the restart reads it again.
function reloadFixture({ own, withAgent }) {
  const commandOptions = [];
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
  const state = { own };
  const services = {
    accounts: {
      get: () => account,
      verifyEndpointTarget: async () => {},
      prepareData: async () => {},
      command: (_id, _tools, _login, _mode, options) => {
        commandOptions.push(options);
        return options.ownSshAgent === false ? base() : ownerLaunch();
      },
    },
    preferences: { get: () => ({ sessionsUseOwnSshAgent: state.own }) },
    tools: () => [{ id: "claude", path: "/bin/sh", installed: true }],
    history: {
      readReloadContext: async () => ({
        observability: { context: { modelId: "claude-opus-4-6" } },
      }),
    },
    models: { read: async () => ({ currentModel: "Opus 4.6" }) },
    sessions: { replace: async (_id, prepare) => prepare(session) },
    sshAgents: agentStub({ withAgent }),
    nonoSandbox: { prepare: async ({ launch }) => launch },
  };
  for (const key of [
    "github",
    "agentbus",
    "memoryIntegration",
    "bindings",
    "requests",
    "sshIntegration",
  ])
    services[key] = { prepare: async ({ launch }) => launch, discard: async () => {} };
  return { ...createReloadLifecycle(services), session, state, commandOptions };
}

test("resume with the switch off gives the session agent's socket or none", async () => {
  for (const [withAgent, expected] of [
    [true, details.socketPath],
    [false, undefined],
  ]) {
    const f = reloadFixture({ own: false, withAgent });
    const plan = await f.prepareReload(f.session, "native-exact");
    assert.equal(f.commandOptions[0].ownSshAgent, false);
    const launch = await f.restartReload(f.session, plan);
    assert.equal(launch.env.SSH_AUTH_SOCK, expected);
  }
});

test("a switch turned off between the preflight and the restart still holds", async () => {
  const f = reloadFixture({ own: true, withAgent: false });
  const plan = await f.prepareReload(f.session, "native-exact");
  assert.equal(plan.launch.env.SSH_AUTH_SOCK, OWNER);
  f.state.own = false;
  const launch = await f.restartReload(f.session, plan);
  assert.equal(launch.env.SSH_AUTH_SOCK, undefined);
});

test("resume with the switch on keeps the owner's socket", async () => {
  const f = reloadFixture({ own: true, withAgent: false });
  const plan = await f.prepareReload(f.session, "native-exact");
  const launch = await f.restartReload(f.session, plan);
  assert.equal(launch.env.SSH_AUTH_SOCK, OWNER);
});

test("the preference validates as a boolean and defaults to true", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-agent-pref-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // An existing preferences file without the key.
  fs.writeFileSync(
    path.join(dir, "preferences.json"),
    JSON.stringify({ autoResumeInterrupted: false }),
  );
  const prefs = new Preferences({ dataDir: dir, home: dir });
  assert.equal(prefs.get().sessionsUseOwnSshAgent, true);
  for (const value of ["false", 0, null, undefined])
    await assert.rejects(() => prefs.update({ sessionsUseOwnSshAgent: value }));
  assert.equal(
    (await prefs.update({ sessionsUseOwnSshAgent: false })).sessionsUseOwnSshAgent,
    false,
  );
  assert.equal(
    new Preferences({ dataDir: dir, home: dir }).get().sessionsUseOwnSshAgent,
    false,
  );
  assert.equal(
    (await prefs.update({ sessionsUseOwnSshAgent: true })).sessionsUseOwnSshAgent,
    true,
  );
});
