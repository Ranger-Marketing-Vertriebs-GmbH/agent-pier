import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PipelineDefinitions } from "../../server/features/pipelines/pipeline-definitions.js";
import { renderProfilePrompt } from "../../server/features/pipelines/profile-validation.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

const copy = serverMessages.pipelineProfiles;

async function fixture(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "agentpier-definitions-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const accounts = {
    get(id) {
      if (!/^local-(claude|codex|opencode)$/.test(id))
        throw Object.assign(new Error("Missing account"), { status: 404 });
      return { id, tool: id.slice(6), kind: "local", hasSecret: true };
    },
  };
  const store = new PipelineDefinitions({ dataDir, accounts });
  return { dataDir, accounts, store };
}
function profile(tool = "codex") {
  return {
    name: "Implement",
    enabled: true,
    config: {
      accountId: `local-${tool}`,
      cliTool: tool,
      models: { available: [""], default: "" },
      prompts: {
        role: "Use the repository conventions.",
        kickoff: "Implement {{target}}",
        params: [],
      },
      permissions: { mode: tool === "codex" ? "never" : "auto" },
      run: { autonomous: true },
    },
  };
}
test("pipeline definitions freeze profiles, reject stale edits and preserve snapshots across restart", async (t) => {
  const { store, dataDir, accounts } = await fixture(t);
  const first = store.saveProfile(profile());
  const pipeline = store.savePipeline({
    name: "Build",
    graph: {
      entry: "work",
      nodes: [{ id: "work", kind: "profile", profileId: first.id }],
      edges: [],
    },
  });
  const snapshot = store.snapshot(pipeline.id);
  store.saveProfile(
    { ...profile(), name: "Renamed", expectedRevision: first.revision },
    first.id,
  );
  assert.equal(snapshot.profiles[first.id].name, "Implement");
  assert.equal(snapshot.profiles[first.id].accountSnapshot.hasSecret, undefined);
  assert.throws(
    () => store.saveProfile({ ...profile(), expectedRevision: first.revision }, first.id),
    { status: 409 },
  );
  assert.throws(() => store.removeProfile(first.id), { status: 409 });
  const reopened = new PipelineDefinitions({ dataDir, accounts });
  assert.equal(reopened.getProfile(first.id).name, "Renamed");
  const latest = reopened.getProfile(first.id);
  reopened.saveProfile(
    { ...latest, enabled: false, expectedRevision: latest.revision },
    first.id,
  );
  assert.throws(() => reopened.snapshot(pipeline.id), { status: 409 });
  assert.throws(
    () => reopened.savePipeline({ ...pipeline, name: "New invalid definition" }),
    { status: 400 },
  );
  reopened.removePipeline(pipeline.id);
  reopened.removeProfile(first.id);
  assert.throws(() => reopened.getProfile(first.id), { status: 404 });
});
test("profile parameters and native permissions validate before persistence", async (t) => {
  const { store } = await fixture(t);
  assert.throws(() => store.saveProfile({ ...profile(), name: "Invalid\nname" }), {
    status: 400,
  });
  const custom = profile();
  custom.config.prompts.params = [{ key: "target", label: "Target", required: true }];
  const saved = store.saveProfile(custom);
  assert.throws(
    () =>
      store.savePipeline({
        name: "Invalid",
        graph: {
          entry: "work",
          nodes: [{ id: "work", kind: "profile", profileId: saved.id }],
          edges: [],
        },
      }),
    { message: copy.noRequiredParameters(saved.name) },
  );
  assert.throws(() => renderProfilePrompt(saved, {}), {
    message: copy.parameterRequired("Target"),
  });
  assert.throws(() => renderProfilePrompt(saved, { target: "x", unknown: "x" }), {
    message: copy.unknownParameter("unknown"),
  });
  assert.match(
    renderProfilePrompt(saved, { target: "{{target}}" }),
    /Implement \{\{target\}\}/,
  );
  for (const tool of ["codex", "claude", "opencode"]) {
    const row = profile(tool);
    row.config.permissions.mode = "unknown";
    assert.throws(() => store.saveProfile(row), {
      message: copy.invalidPermissionMode(tool),
    });
  }
  assert.throws(
    () =>
      store.saveProfile({
        ...profile(),
        config: { ...profile().config, accountId: "local-claude" },
      }),
    { message: copy.accountCliMismatch },
  );
});
test("verification plans are bounded, secret-free profile seeds are editable and seed deletion persists", async (t) => {
  const { store, dataDir, accounts } = await fixture(t);
  const seed = store.listProfiles().find((item) => item.seedKey);
  assert.ok(seed);
  for (const pipeline of store.listPipelines()) store.removePipeline(pipeline.id);
  store.removeProfile(seed.id);
  assert.ok(
    !new PipelineDefinitions({ dataDir, accounts })
      .listProfiles()
      .some((item) => item.id === seed.id),
  );
  const config = store.saveVerification("project-fixture", {
    steps: [{ name: "Test", command: "npm test", timeoutMs: 1000, blocking: true }],
  });
  assert.equal(config.steps[0].blocking, true);
  assert.deepEqual(store.getVerification("project-fixture"), config);
  assert.throws(
    () =>
      store.saveVerification("project-fixture", {
        steps: [{ name: "Bad", command: "x", timeoutMs: 7200001, blocking: true }],
      }),
    { message: copy.verificationTimeoutRange },
  );
  assert.throws(
    () =>
      store.saveVerification("project-fixture", {
        steps: [{ name: "Bad", command: "x", timeoutMs: 1000, blocking: "false" }],
      }),
    { message: copy.verificationBlockingBoolean },
  );
});
test("a pipeline naming an unknown task profile reports the missing profile", async (t) => {
  const { store } = await fixture(t);
  const graph = {
    entry: "work",
    nodes: [{ id: "work", kind: "profile", profileId: "missing-profile" }],
    edges: [],
  };
  assert.throws(() => store.savePipeline({ name: "Unknown", graph }), {
    message: copy.notFound,
    status: 400,
  });
  assert.throws(() => store.getProfile("missing-profile"), {
    message: copy.notFound,
    status: 404,
  });
});
test("a profile opts in to earlier verdicts explicitly; anything but a boolean is refused", async (t) => {
  const { store } = await fixture(t);
  const base = profile();
  const plain = store.saveProfile(base);
  assert.deepEqual(plain.config.run, { autonomous: true });
  const reading = store.saveProfile({
    ...base,
    config: { ...base.config, run: { autonomous: true, earlierVerdicts: true } },
  });
  assert.deepEqual(reading.config.run, { autonomous: true, earlierVerdicts: true });
  const off = store.saveProfile({
    ...base,
    config: { ...base.config, run: { autonomous: true, earlierVerdicts: false } },
  });
  assert.deepEqual(off.config.run, { autonomous: true });
  assert.throws(
    () =>
      store.saveProfile({
        ...base,
        config: { ...base.config, run: { autonomous: true, earlierVerdicts: "yes" } },
      }),
    { status: 400, message: copy.earlierVerdictsBoolean },
  );
});

test("a task profile grants REA or Craft Anything only when it names them", async (t) => {
  const { store } = await fixture(t);
  const base = profile();
  assert.equal(store.saveProfile(base).config.toolAccess, undefined);
  const granted = store.saveProfile({
    ...base,
    config: { ...base.config, toolAccess: ["craft-anything", "rea"] },
  });
  assert.deepEqual(granted.config.toolAccess, ["rea", "craft-anything"]);
  const none = store.saveProfile({ ...base, config: { ...base.config, toolAccess: [] } });
  assert.equal(none.config.toolAccess, undefined);
  assert.throws(
    () =>
      store.saveProfile({ ...base, config: { ...base.config, toolAccess: ["github"] } }),
    { status: 400, message: copy.invalidToolAccess },
  );
});

test("a parallel group's member profiles are validated, frozen and kept referenced", async (t) => {
  const { store } = await fixture(t);
  const build = store.saveProfile(profile());
  const security = store.saveProfile({ ...profile("claude"), name: "Security" });
  const code = store.saveProfile({ ...profile("opencode"), name: "Code" });
  const graph = (memberProfile) => ({
    entry: "build",
    nodes: [
      { id: "build", kind: "profile", profileId: build.id },
      {
        id: "review",
        kind: "parallel",
        members: [
          { id: "security", profileId: security.id },
          { id: "code", profileId: memberProfile },
        ],
      },
    ],
    edges: [{ from: "build", to: "review", condition: "default" }],
  });
  assert.throws(() => store.savePipeline({ name: "Review", graph: graph("missing") }), {
    status: 400,
  });
  const pipeline = store.savePipeline({ name: "Review", graph: graph(code.id) });
  const snapshot = store.snapshot(pipeline.id);
  assert.deepEqual(
    Object.keys(snapshot.profiles).sort(),
    [build.id, security.id, code.id].sort(),
  );
  assert.equal(snapshot.profiles[security.id].accountSnapshot.tool, "claude");
  assert.throws(() => store.removeProfile(code.id), { message: copy.stillReferenced });
});

test("a pipeline keeps an optional token budget within its bound", async (t) => {
  const { store } = await fixture(t);
  const first = store.saveProfile(profile());
  const graph = {
    entry: "work",
    nodes: [{ id: "work", kind: "profile", profileId: first.id }],
    edges: [],
  };
  const pipeline = store.savePipeline({ name: "Budget", graph, tokenBudget: 250000 });
  assert.equal(pipeline.tokenBudget, 250000);
  assert.equal(store.snapshot(pipeline.id).pipeline.tokenBudget, 250000);
  for (const tokenBudget of [0, 2.5, "1000", 1_000_000_001])
    assert.throws(() => store.savePipeline({ name: "Bad", graph, tokenBudget }), {
      status: 400,
    });
  // An update that leaves the budget out (an older client) keeps it; null removes it.
  const kept = store.savePipeline(
    { name: "Renamed", graph, expectedRevision: pipeline.revision },
    pipeline.id,
  );
  assert.equal(kept.tokenBudget, 250000);
  const cleared = store.savePipeline(
    { name: "Budget", graph, tokenBudget: null, expectedRevision: kept.revision },
    pipeline.id,
  );
  assert.equal(Object.hasOwn(cleared, "tokenBudget"), false);
  const still = store.savePipeline(
    { name: "Budget", graph, expectedRevision: cleared.revision },
    pipeline.id,
  );
  assert.equal(Object.hasOwn(still, "tokenBudget"), false);
});
