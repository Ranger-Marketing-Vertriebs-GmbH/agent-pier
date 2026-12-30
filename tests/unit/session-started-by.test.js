import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSessionLifecycle } from "../../server/application/session-lifecycle.js";
import { buildSessionLaunch } from "../../server/features/sessions/session-creation.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

const startedBy = { kind: "agent", assistantId: "a1", name: "Home" };

function fixture(nono) {
  const created = [];
  const services = {
    config: { home: "/tmp", dataDir: "/tmp" },
    accounts: {
      verifyEndpointTarget: async () => {},
      command: () => ({ command: "/bin/sh", args: [], env: {} }),
    },
    providerAccess: {
      resolve: () => ({ account: { id: "account", tool: "codex", name: "test" } }),
    },
    preferences: { get: () => ({ defaultCwd: "/tmp" }) },
    tools: () => [],
    directory: async (x) => x,
    sessions: {
      list: async () => [],
      create: async (options) => {
        created.push(options);
        return { ...options, status: "running" };
      },
    },
  };
  for (const key of [
    "github",
    "agentbus",
    "memoryIntegration",
    "bindings",
    "requests",
    "nonoSandbox",
  ])
    services[key] = {
      prepare: async ({ launch }) => launch,
      discard: async () => {},
    };
  if (nono) services.nonoSandbox = { ...services.nonoSandbox, ...nono };
  return { created, services, ...createSessionLifecycle(services) };
}

test("the trusted startedBy reaches the created session", async () => {
  const f = fixture();
  await f.launch({}, false, { id: "s1", startedBy });
  assert.deepEqual(f.created[0].startedBy, startedBy);
});

test("a startedBy in the request body is ignored", async () => {
  const f = fixture();
  await f.launch({ startedBy }, false, { id: "s2" });
  assert.equal("startedBy" in f.created[0], false);
});

test("a launch whose folders nono cannot keep in place says so on the session", async () => {
  for (const pinned of [false, undefined]) {
    const f = fixture({
      prepare: async ({ launch }) => ({ ...launch, sandboxPinned: pinned }),
    });
    await f.launch({ nonoProfile: "mine" }, false, { id: "s5" });
    assert.equal(f.created[0].sandbox.pinned, pinned);
  }
});

test("a sandboxed launch marks its account before the CLI starts", async () => {
  const f = fixture();
  const record = { id: "account", tool: "codex", name: "test" };
  let saved = 0;
  Object.assign(f.services.accounts, {
    accounts: [record],
    profile: () => os.tmpdir(),
    save: () => saved++,
  });
  await f.launch({}, false, { id: "s6" });
  assert.equal(record.sandboxedAt, undefined);
  let marked;
  f.services.sessions.create = async (options) => {
    marked = record.sandboxedAt;
    return options;
  };
  await f.launch({ nonoProfile: "mine" }, false, { id: "s7" });
  assert.ok(marked);
  await f.launch({ nonoProfile: "mine" }, false, { id: "s8" });
  assert.deepEqual([record.sandboxedAt, saved], [marked, 1]);
  // Nothing ran, nothing is marked.
  delete record.sandboxedAt;
  f.services.nonoSandbox.prepare = async () => {
    throw Error("refused");
  };
  await assert.rejects(f.launch({ nonoProfile: "mine" }, false, { id: "s9" }));
  assert.equal(record.sandboxedAt, undefined);
});

test("startedBy is refused together with a pipeline", async () => {
  const f = fixture();
  await assert.rejects(
    f.launch({}, false, { id: "s3", startedBy, pipeline: { runId: "r" } }),
  );
  assert.equal(f.created.length, 0);
});

test("startedBy is refused for a login session", async () => {
  const f = fixture();
  await assert.rejects(f.launch({}, true, { id: "s4", startedBy }));
  assert.equal(f.created.length, 0);
});

test("buildSessionLaunch persists a valid startedBy and refuses malformed ones", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-started-by-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const manager = {
    directory,
    file: (id) => path.join(directory, `${id}.json`),
    target: (id) => `agentpier-${id}`,
    sessionName: (id) => `agentpier-${id}`,
    save: async (session) =>
      fs.writeFileSync(
        path.join(directory, `${session.id}.json`),
        JSON.stringify(session),
      ),
  };
  const options = (extra) => ({
    name: "Agent session",
    tool: "claude",
    accountId: "local-claude",
    cwd: directory,
    command: process.execPath,
    args: [],
    env: {},
    ...extra,
  });
  const { session } = await buildSessionLaunch(manager, options({ startedBy }));
  assert.deepEqual(session.startedBy, startedBy);
  for (const sandbox of [{ profile: "mine", pinned: false }, { profile: "mine" }])
    assert.deepEqual(
      (await buildSessionLaunch(manager, options({ sandbox }))).session.sandbox,
      sandbox,
    );
  const { session: plain } = await buildSessionLaunch(manager, options());
  assert.equal("startedBy" in plain, false);
  for (const bad of [
    { kind: "agent", assistantId: "../x", name: "Home" },
    { kind: "user", assistantId: "a1", name: "Home" },
    { kind: "agent", assistantId: "a1", name: "x".repeat(101) },
    { kind: "agent", assistantId: "a1", name: 5 },
    "agent",
  ])
    await assert.rejects(
      buildSessionLaunch(manager, options({ startedBy: bad })),
      (error) => {
        assert.equal(error.message, serverMessages.sessions.invalidOptions);
        return true;
      },
    );
});
