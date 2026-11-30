import test from "node:test";
import assert from "node:assert/strict";
import { createSessionLifecycle } from "../../server/application/session-lifecycle.js";

const startedBy = { kind: "agent", assistantId: "a1", name: "Home" };
const bound = { projectId: "p-ssh", launch: { path: "/tmp" } };

function fixture({ tool = "codex", sshProject, createFails = false } = {}) {
  const calls = { record: [], discard: [] };
  const services = {
    config: { home: "/tmp", dataDir: "/tmp" },
    accounts: {
      verifyEndpointTarget: async () => {},
      command: () => ({ command: "/bin/sh", args: [], env: {} }),
    },
    providerAccess: {
      resolve: () => ({ account: { id: "account", tool, name: "test" } }),
    },
    preferences: { get: () => ({ defaultCwd: "/tmp" }) },
    tools: () => [],
    directory: async (x) => x,
    sessions: {
      list: async () => [],
      stop: async () => {},
      remove: async () => {},
      create: async (options) => {
        if (createFails) throw new Error("boom");
        return { ...options, createdAt: "t", status: "running" };
      },
    },
    sessionBrowserGrants: {
      validate: (access) => ({ browserIds: access?.browserIds ?? [] }),
      record: (session, options) => calls.record.push({ session, ...options }),
      discard: (id) => calls.discard.push(id),
    },
  };
  for (const key of ["github", "agentbus", "memoryIntegration", "bindings", "requests"])
    services[key] = { prepare: async ({ launch }) => launch, discard: async () => {} };
  services.nonoSandbox = { prepare: async ({ launch }) => launch };
  if (sshProject)
    services.sshIntegration = {
      prepare: async ({ launch }) => ({ ...launch, sshTools: { project: sshProject } }),
      discard: async () => {},
    };
  return { calls, ...createSessionLifecycle(services) };
}

test("an owner launch records inheritance and the SSH tools' project binding", async () => {
  const f = fixture({ sshProject: bound });
  await f.launch({}, false, { id: "s1" });
  assert.equal(f.calls.record[0].inherit, true);
  assert.equal(f.calls.record[0].projectBinding, bound);
});

test("an agent-started launch does not inherit", async () => {
  const f = fixture();
  await f.launch({}, false, { id: "s2", startedBy });
  assert.equal(f.calls.record[0].inherit, false);
});

test("an Autopilot launch does not inherit", async () => {
  const f = fixture();
  await f.launch({}, false, { id: "s3", autopilot: true });
  assert.equal(f.calls.record[0].inherit, false);
});

test("a launch folder that is no project records no binding", async () => {
  const f = fixture();
  await f.launch({ cwd: "/nonexistent-agentpier-folder" }, false, { id: "s4" });
  assert.equal(f.calls.record[0].projectBinding, null);
});

test("browsers are refused for a login, a pipeline step and a non-coding tool", async () => {
  const ineligible = { code: "BROWSER_SESSION_INELIGIBLE" };
  const body = { browserAccess: { browserIds: ["b-000000000001"] } };
  await assert.rejects(fixture().launch(body, true, {}), ineligible);
  await assert.rejects(
    fixture().launch(body, false, { pipeline: { id: "p" } }),
    ineligible,
  );
  await assert.rejects(fixture({ tool: "nope" }).launch(body, false, {}), ineligible);
});

test("a failed launch discards the browser grants", async () => {
  const f = fixture({ createFails: true });
  await assert.rejects(f.launch({}, false, { id: "s5" }), { message: "boom" });
  assert.deepEqual(f.calls.discard, ["s5"]);
});
