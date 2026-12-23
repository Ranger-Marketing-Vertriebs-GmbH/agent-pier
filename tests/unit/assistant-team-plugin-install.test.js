import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import {
  provisionTeamPlugin,
  teamPluginDirectory,
} from "../../server/features/assistants/team-plugin-install.js";
import { runtimeManifest } from "../../server/features/assistants/runtimes/openclaw/runtime-manifest.js";
import { writeGuardRuntimes } from "../../server/features/assistants/native-capabilities.js";
test("managed plugin assets are private, reproducible and repaired without adopting a symlink", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "team-plugin-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const paths = runtimePaths(dataDir),
    options = { paths, runtimeVersion: "2026.12.18" };
  const first = provisionTeamPlugin(options);
  assert.ok(fs.existsSync(path.join(first.directory, "index.js")));
  // Every module the shipped plugin imports is provisioned beside it.
  for (const name of fs.readdirSync(first.directory).filter((n) => n.endsWith(".js")))
    for (const [, target] of fs
      .readFileSync(path.join(first.directory, name), "utf8")
      .matchAll(/from "\.\/([^"]+)"/g))
      assert.ok(fs.existsSync(path.join(first.directory, target)), target);
  assert.ok(fs.existsSync(path.join(first.directory, "tool-guard.js")));
  assert.equal(fs.statSync(first.directory).mode & 0o777, 0o700);
  // The shipped shopping skill, in a private folder of its own.
  const skill = path.join(first.directory, "skills", "agentpier-shopping", "SKILL.md");
  const shipped = new URL(
    "../../server/features/assistants/team-plugin/skills/agentpier-shopping/SKILL.md",
    import.meta.url,
  );
  assert.ok(fs.readFileSync(skill).equals(fs.readFileSync(shipped)));
  assert.equal(fs.statSync(path.dirname(skill)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(first.directory, "skills")).mode & 0o777, 0o700);
  assert.deepEqual(provisionTeamPlugin(options), first);
  fs.unlinkSync(path.join(first.directory, "index.js"));
  assert.deepEqual(provisionTeamPlugin(options), first);
  fs.unlinkSync(path.join(first.directory, "index.js"));
  fs.symlinkSync(path.join(dataDir, "outside"), path.join(first.directory, "index.js"));
  assert.throws(() => provisionTeamPlugin(options), /Unsafe/);
  assert.equal(fs.existsSync(path.join(dataDir, "outside")), false);
  assert.throws(
    () => provisionTeamPlugin({ ...options, runtimeVersion: "future" }),
    /compatib/,
  );
});

test("managed plugin supports the qualified predecessor for cross-version rollback", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "team-plugin-previous-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const paths = runtimePaths(dataDir);
  const previous = provisionTeamPlugin({ paths, runtimeVersion: "2026.11.13" });
  assert.ok(fs.existsSync(path.join(previous.directory, "workflow-tools.js")));
  assert.throws(
    () => provisionTeamPlugin({ paths, runtimeVersion: "2026.11.6" }),
    /Incompatible/,
  );
});

test("plugin compatibility follows the manifest's runtime and declared rollback targets", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "team-plugin-manifest-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const paths = runtimePaths(dataDir);
  assert.ok(Array.isArray(runtimeManifest.rollbackTargets));
  for (const runtimeVersion of [
    runtimeManifest.version,
    ...runtimeManifest.rollbackTargets,
  ])
    assert.ok(provisionTeamPlugin({ paths, runtimeVersion }).directory);
  assert.throws(
    () =>
      provisionTeamPlugin({ paths, runtimeVersion: `${runtimeManifest.version}-next` }),
    /Incompatible/,
  );
});
test("the team proposal tool lets the model cite an explicit owner request", async () => {
  const { default: plugin } =
    await import("../../server/features/assistants/team-plugin/index.js");
  const tools = [];
  plugin.register({
    pluginConfig: undefined,
    registrationMode: "cli-metadata",
    registerTool: (tool) => tools.push(tool),
  });
  const propose = tools
    .map((tool) => tool.create({ agentId: "a", sessionKey: "s" }))
    .find((tool) => tool.name === "agentpier_team_propose");
  const { properties, required } = propose.parameters;
  assert.deepEqual(required, ["objective", "members"]);
  assert.equal(properties.ownerRequestedTeam.type, "boolean");
  assert.equal(properties.ownerRequestQuote.maxLength, 300);
  assert.match(propose.description, /verbatim/);
  // A member may run on a model the lead picked from agentpier_team_models.
  const member = properties.members.items;
  assert.deepEqual(member.properties.model.required, ["connectionId", "modelId"]);
  assert.equal(member.properties.model.properties.connectionId.maxLength, 200);
  assert.equal(member.properties.model.properties.modelId.maxLength, 256);
  assert.ok(!member.required.includes("model"));
  assert.match(propose.description, /agentpier_team_models/);
});

// Version gates that must move with the runtime pin (docs/assistant-runtime-updates.md).
const calendar = (version) => {
  const match = /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(version);
  assert.ok(match, `${version} is not a calendar version`);
  return match.slice(1).map(Number);
};
const older = (a, b) => {
  const [x, y] = [calendar(a), calendar(b)];
  const n = x.findIndex((part, i) => part !== y[i]);
  return n >= 0 && x[n] < y[n];
};

test("rollback targets are distinct, older qualified runtimes, newest first", () => {
  const { version, rollbackTargets } = runtimeManifest;
  assert.ok(rollbackTargets.length > 0);
  assert.equal(new Set(rollbackTargets).size, rollbackTargets.length);
  for (const target of rollbackTargets)
    assert.ok(older(target, version), `${target} is not older than ${version}`);
  for (let n = 1; n < rollbackTargets.length; n++)
    assert.ok(older(rollbackTargets[n], rollbackTargets[n - 1]), rollbackTargets[n]);
});

test("the memory write guard covers the pinned runtime and only startable ones", () => {
  const { version, rollbackTargets } = runtimeManifest;
  // Without the pin, memory write and edit silently stay read-only after an update.
  assert.ok(writeGuardRuntimes.includes(version), `${version} lacks the write guard`);
  for (const runtime of writeGuardRuntimes)
    assert.ok(
      [version, ...rollbackTargets].includes(runtime),
      `${runtime} is neither pinned nor a rollback target`,
    );
});

test("the ask, delegate and members descriptions tell leads about member conversations", async () => {
  const { default: plugin } =
    await import("../../server/features/assistants/team-plugin/index.js");
  const tools = [];
  plugin.register({
    pluginConfig: undefined,
    registrationMode: "cli-metadata",
    registerTool: (tool) => tools.push(tool),
  });
  const byName = Object.fromEntries(
    tools
      .map((tool) => tool.create({ agentId: "a", sessionKey: "s" }))
      .map((tool) => [tool.name, tool]),
  );
  assert.match(byName.agentpier_team_ask.description, /ask each other/);
  assert.match(byName.agentpier_team_delegate.description, /agree among themselves/);
  // A member hands tasks only to permanent colleagues (peer-request-rules.js).
  assert.match(
    byName.agentpier_team_delegate.description,
    /hand tasks only to permanent ones/,
  );
  assert.match(byName.agentpier_team_members.description, /colleagues sent them/);
});

test("the plugin folder's digest is read once, not on every lookup", (t) => {
  const first = teamPluginDirectory("/runtime");
  const reads = t.mock.method(fs, "readFileSync");
  assert.equal(teamPluginDirectory("/runtime"), first);
  assert.equal(
    teamPluginDirectory("/other"),
    path.join("/other", path.relative("/runtime", first)),
  );
  assert.equal(
    reads.mock.calls.filter(([file]) => String(file).includes("team-plugin")).length,
    0,
  );
});
