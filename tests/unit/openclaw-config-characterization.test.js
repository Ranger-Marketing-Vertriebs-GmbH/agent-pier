import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { prepareRuntimeConfig } from "../../server/features/assistants/runtimes/openclaw/runtime-config.js";
import { readJSON } from "../../server/lib/storage.js";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return runtimePaths(dir);
}
const teams = (extra = {}) => ({
  directory: "/private/plugin",
  connection: { url: "http://127.0.0.1:1235", token: "bridge" },
  hostMaxConcurrent: 4,
  ...extra,
});
const profile = {
  id: "a1",
  runtimeAgentId: "ap-a1",
  capabilities: { memory: true, reminders: true },
};

test("without teams the Gateway gets only session_status and no plugin of its own", (t) => {
  const paths = fixture(t);
  prepareRuntimeConfig(paths, 1234);
  const config = readJSON(paths.config);
  // Deliberately changed with agent shell access: the global exec floor is "deny",
  // since OpenClaw's gateway host otherwise defaults exec to "full". Session tools
  // are limited to the calling agent's own sessions (default "all").
  assert.deepEqual(config.tools, {
    allow: ["session_status"],
    toolSearch: { mode: "directory" },
    codeMode: false,
    exec: { mode: "deny" },
    sessions: { visibility: "agent" },
  });
  // The Codex harness is switched off on purpose (locked-core.js withheldPlugins), so
  // the Gateway's plugin convergence never installs it for an `openai/…` model.
  assert.deepEqual(config.plugins, {
    slots: { memory: "none" },
    entries: { codex: { enabled: false } },
  });
  assert.equal(config.cron.enabled, false);
  assert.deepEqual(config.agents.defaults.skills, []);
  assert.equal(config.agents.defaults.maxConcurrent, 8);
  assert.equal(config.gateway.bind, "loopback");
  assert.equal(config.gateway.controlUi.enabled, false);
  assert.deepEqual(config.channels, {});
  assert.equal(config.browser.enabled, false);
});

test("native teams grant profile tools without guarded writes on a fresh start", (t) => {
  const paths = fixture(t);
  prepareRuntimeConfig(paths, 1234);
  const seeded = readJSON(paths.config);
  seeded.agents.entries = { "ap-a1": { id: "ap-a1", tools: { allow: ["write"] } } };
  fs.writeFileSync(paths.config, JSON.stringify(seeded));
  prepareRuntimeConfig(
    paths,
    1234,
    teams({ native: { token: "hook" }, profiles: [profile] }),
  );
  const config = readJSON(paths.config);
  assert.deepEqual(config.agents.entries["ap-a1"].tools.allow, [
    "session_status",
    "agentpier_team_propose",
    "agentpier_team_status",
    "agentpier_team_stop",
    "agentpier_team_members",
    "agentpier_team_ask",
    "agentpier_team_delegate",
    "agentpier_team_cancel",
    "agentpier_team_groups",
    "agentpier_team_group_delegate",
    "agentpier_team_archive",
    "agentpier_team_grant",
    "agentpier_team_member_update",
    "agentpier_team_member_summarise",
    "agentpier_team_models",
    "agentpier_team_member_routine",
    "agentpier_team_promote",
    "agentpier_team_templates",
    // A lead never holds the member tools (agentpier_team_peers and the rest).
    "memory_search",
    "memory_get",
    "read",
    // Its own earlier chats, read only, with memory on.
    "sessions_list",
    "sessions_history",
    "sessions_search",
    "agentpier_reminder",
    "agentpier_routine",
    "agentpier_hook",
    "agentpier_workspace",
    "agentpier_share_file",
    "agentpier_pinboard",
    "agentpier_card",
    "ask_user",
    "agentpier_goal",
    "agentpier_ssh_access",
    "agentpier_coding_session",
    "agentpier_mail",
    "agentpier_project",
    "agentpier_preview",
  ]);
  assert.equal(config.agents.entries["ap-a1"].memory.search.enabled, true);
  assert.equal(config.cron.enabled, true);
  assert.equal(config.agents.defaults.maxConcurrent, 12);
});

test("a start with Craft Anything available grants agentpier_craft after agentpier_project", (t) => {
  const paths = fixture(t);
  prepareRuntimeConfig(paths, 1234);
  const seeded = readJSON(paths.config);
  seeded.agents.entries = { "ap-a1": { id: "ap-a1" } };
  fs.writeFileSync(paths.config, JSON.stringify(seeded));
  const allow = (craft) => {
    prepareRuntimeConfig(
      paths,
      1234,
      teams({ native: { token: "hook" }, profiles: [profile], craft }),
    );
    return readJSON(paths.config).agents.entries["ap-a1"].tools.allow;
  };
  assert.ok(!allow(false).includes("agentpier_craft"));
  const tools = allow(true);
  assert.equal(tools.indexOf("agentpier_craft"), tools.indexOf("agentpier_project") + 1);
});

test("maintenance keeps native cron off", (t) => {
  const paths = fixture(t);
  prepareRuntimeConfig(paths, 1234, teams({ native: { token: "hook" }, profiles: [] }), {
    maintenance: true,
  });
  assert.equal(readJSON(paths.config).cron.enabled, false);
});

test("models and unknown keys of an existing file survive a start", (t) => {
  const paths = fixture(t);
  prepareRuntimeConfig(paths, 1234);
  const seeded = readJSON(paths.config);
  seeded.models = { providers: { p: { baseUrl: "http://127.0.0.1:9" } } };
  seeded.custom = { kept: true };
  fs.writeFileSync(paths.config, JSON.stringify(seeded));
  prepareRuntimeConfig(paths, 1234);
  const config = readJSON(paths.config);
  assert.deepEqual(config.models, seeded.models);
  assert.deepEqual(config.custom, { kept: true });
});

test("native teams wire the plugin, memory, tools, cron and skills", (t) => {
  const paths = fixture(t);
  prepareRuntimeConfig(paths, 1234, teams({ native: { token: "hook" }, profiles: [] }));
  const config = readJSON(paths.config);
  assert.deepEqual(config.plugins.allow, [
    "agentpier-teams",
    "openai",
    "memory-core",
    "skill-workshop",
  ]);
  assert.deepEqual(config.plugins.load, { paths: ["/private/plugin"] });
  // Kept beside the plugins AgentPier enables, and never in the allow list.
  assert.deepEqual(config.plugins.entries.codex, { enabled: false });
  assert.deepEqual(config.plugins.entries["agentpier-teams"], {
    enabled: true,
    // Its exec record reads each run's model input (team-plugin/exec-processes.js).
    hooks: { allowConversationAccess: true },
    config: {
      url: "http://127.0.0.1:1235",
      token: "bridge",
      workspaces: paths.workspaces,
    },
    // The chat title method runs on the asking agent's model (team-plugin/chat-title.js).
    llm: { allowAgentIdOverride: true },
  });
  assert.equal(config.plugins.slots.memory, "memory-core");
  assert.deepEqual(config.plugins.entries["memory-core"], {
    enabled: true,
    config: { dreaming: { enabled: false } },
  });
  assert.deepEqual(config.memory.search, {
    enabled: false,
    provider: "none",
    sources: ["memory"],
    rememberAcrossConversations: false,
  });
  assert.deepEqual(config.tools.allow, [
    "session_status",
    "agentpier_team_propose",
    "agentpier_team_status",
    "agentpier_team_stop",
    "agentpier_team_members",
    "agentpier_team_ask",
    "agentpier_team_delegate",
    "agentpier_team_cancel",
    "agentpier_team_groups",
    "agentpier_team_group_delegate",
    "agentpier_team_archive",
    "agentpier_team_grant",
    "agentpier_team_member_update",
    "agentpier_team_member_summarise",
    "agentpier_team_models",
    "agentpier_team_member_routine",
    "agentpier_team_promote",
    "agentpier_team_templates",
    "agentpier_team_peers",
    "agentpier_team_peer_ask",
    "agentpier_team_peer_delegate",
    "agentpier_team_report",
    "memory_search",
    "memory_get",
    "read",
    "write",
    "edit",
    "sessions_list",
    "sessions_history",
    "sessions_search",
    "agentpier_reminder",
    "agentpier_routine",
    "agentpier_workspace",
    "agentpier_ssh",
    "agentpier_share_file",
    "agentpier_pinboard",
    "agentpier_card",
    "agentpier_goal",
    "agentpier_hook",
    "agentpier_ssh_access",
    "agentpier_coding_session",
    "agentpier_mail",
    "agentpier_project",
    "agentpier_preview",
    "agentpier_craft",
    "agentpier_device",
    "ask_user",
    // Compiled before any agent uses them; each agent's entry names its own tools.
    "web_fetch",
    "view_image",
  ]);
  // OpenClaw's own `main` agent never inherits that upper bound.
  assert.deepEqual(config.agents.entries.main.tools.allow, ["session_status"]);
  assert.equal(config.tools.fs.workspaceOnly, true);
  assert.deepEqual(config.cron, {
    enabled: true,
    webhookToken: "hook",
    webhookSsrfPolicy: { allowedHostnames: ["127.0.0.1"] },
  });
  assert.deepEqual(config.plugins.entries["skill-workshop"], {
    enabled: true,
    config: { autonomous: { mode: "off" } },
  });
  assert.equal(config.skills.workshop, undefined);
});
