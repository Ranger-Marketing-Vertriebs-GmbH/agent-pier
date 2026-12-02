import test from "node:test";
import assert from "node:assert/strict";

// OpenClaw's tool search (directory mode, runtime-config.js) defers every tool
// schema behind its directory except the core file tools, `message` and tools
// marked `catalogMode: "direct-only"`. A member's report is the only way its result
// reaches its lead, so it stays visible; every other team tool is found through
// the directory, unless it declares repeatable actions (below).
const direct = ["agentpier_team_report"];

test("only the member report is a direct-only team tool", async () => {
  const { default: plugin } =
    await import("../../server/features/assistants/team-plugin/index.js");
  const tools = [];
  plugin.register({
    registrationMode: "cli-metadata",
    registerTool: (tool) => tools.push(tool),
  });
  const created = tools
    .map((tool) => tool.create({ agentId: "a", sessionKey: "s" }))
    .filter(Boolean);
  assert.ok(created.length > direct.length);
  const marked = created
    .filter((tool) => tool.catalogMode !== undefined)
    .map((tool) => [tool.name, tool.catalogMode]);
  assert.deepEqual(
    marked,
    direct.map((name) => [name, "direct-only"]),
  );
});

// OpenClaw's tool repeat guard (2026.11.12, docs/tools/loop-detection.md) notes the
// third identical call in a row and ends the turn at the twentieth, except for a
// tool's `repeatable` actions. Exactly the polling reads are repeatable, never an
// action that changes anything. OpenClaw also keeps a repeatable tool's schema
// visible beside the directory (tool-search isDirectVisibleCatalogTool).
const repeatable = {
  agentpier_coding_session: ["wait"],
  agentpier_craft: ["status"],
  agentpier_device: ["ui", "screenshot", "logs"],
  agentpier_ssh: ["job"],
  agentpier_ssh_access: ["status"],
  agentpier_workspace: ["coding_status"],
};

test("exactly the polling actions of the team tools are repeatable", async () => {
  const { default: plugin } =
    await import("../../server/features/assistants/team-plugin/index.js");
  const tools = [];
  plugin.register({
    registrationMode: "cli-metadata",
    registerTool: (tool) => tools.push(tool),
  });
  const created = tools
    .map((tool) => tool.create({ agentId: "a", sessionKey: "s" }))
    .filter(Boolean);
  const marked = Object.fromEntries(
    created
      .filter((tool) => tool.repeatable !== undefined)
      .map((tool) => [tool.name, tool.repeatable]),
  );
  assert.deepEqual(
    marked,
    Object.fromEntries(
      Object.entries(repeatable).map(([name, actions]) => [name, { actions }]),
    ),
  );
  // Every listed action is one the tool takes; OpenClaw accepts 1 to 16 of them.
  for (const tool of created.filter((t) => t.repeatable)) {
    const { actions } = tool.repeatable;
    assert.ok(actions.length >= 1 && actions.length <= 16, tool.name);
    for (const action of actions)
      assert.ok(tool.parameters.properties.action.enum.includes(action), action);
  }
});
