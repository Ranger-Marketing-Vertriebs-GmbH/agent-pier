import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CODING_CLI_IDS } from "../../server/features/clis/catalog.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { writePrivate } from "../../server/lib/storage.js";
import { sessionServers, sessionShapes } from "../fixtures/cli-mcp-shapes.js";

const temporary = (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-session-config-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};
const manifest = (name) => ({ name, version: "1.0.0", description: "Test plugin." });

test("every coding CLI driver adds MCP servers and reminders to a launch", () => {
  for (const id of CODING_CLI_IDS) {
    const driver = cliDriver(id);
    assert.equal(typeof driver.addMcpServer, "function", id);
    // A start hook, or instruction files for a CLI without hooks.
    assert.equal(typeof (driver.addReminder ?? driver.addInstructions), "function", id);
  }
});

test("Codex takes each MCP server as one -c mcp_servers.<name> override", () => {
  const launch = { args: [], env: {} };
  for (const server of sessionServers) cliDriver("codex").addMcpServer(launch, server);
  assert.deepEqual(launch, sessionShapes.codex);
});

test("OpenCode merges each MCP server into OPENCODE_CONFIG_CONTENT", () => {
  const launch = { args: [], env: {} };
  for (const server of sessionServers) cliDriver("opencode").addMcpServer(launch, server);
  assert.deepEqual(launch.args, sessionShapes.opencode.args);
  assert.deepEqual(
    JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT),
    sessionShapes.opencode.config,
  );
  // Existing content stays, in its order, ahead of the added servers.
  const kept = { args: [], env: { OPENCODE_CONFIG_CONTENT: '{"plugin":["x"]}' } };
  cliDriver("opencode").addMcpServer(kept, sessionServers[0]);
  assert.equal(
    kept.env.OPENCODE_CONFIG_CONTENT,
    JSON.stringify({
      plugin: ["x"],
      mcp: {
        servers: {
          agentpier_one: sessionShapes.opencode.config.mcp.servers.agentpier_one,
        },
      },
    }),
  );
});

test("Claude Code gets one --plugin-dir per server with its manifest and .mcp.json", (t) => {
  const root = temporary(t);
  const launch = { args: [], env: {} };
  const plugins = sessionServers.map((server, index) => {
    const plugin = path.join(root, `plugin-${index}`);
    cliDriver("claude").addMcpServer(launch, server, {
      pluginFolder: () => plugin,
      manifest: manifest(`agentpier-${index}`),
      write: writePrivate,
    });
    return plugin;
  });
  assert.deepEqual(launch, {
    args: plugins.flatMap((plugin) => ["--plugin-dir", plugin]),
    env: {},
  });
  plugins.forEach((plugin, index) => {
    const read = (file) => fs.readFileSync(path.join(plugin, file), "utf8");
    assert.equal(
      read(".claude-plugin/plugin.json"),
      JSON.stringify(manifest(`agentpier-${index}`), null, 2) + "\n",
    );
    assert.equal(
      read(".mcp.json"),
      JSON.stringify(sessionShapes.claude.mcpJson[index], null, 2) + "\n",
    );
  });
});

test("addReminder wires one start hook per CLI", (t) => {
  const root = temporary(t);
  const reminder = (folder) => ({
    name: "MEMORY",
    script: "/opt/agentpier/memory-hook.js",
    folder,
    invalid: () => new Error("invalid"),
  });
  const codex = { args: [], env: {} };
  cliDriver("codex").addReminder(codex, reminder());
  assert.deepEqual(codex.args, [
    "-c",
    'hooks.SessionStart=[{"hooks"=[{"type"="command","command"="\\"${AGENTPIER_HOOK_NODE:?}\\" \\"${AGENTPIER_MEMORY_HOOK:?}\\"","timeout"=5}]}]',
  ]);
  assert.equal(codex.env.AGENTPIER_MEMORY_HOOK, "/opt/agentpier/memory-hook.js");

  // OpenCode has no hooks; its model reads the MCP servers' own instructions.
  assert.equal(cliDriver("opencode").addReminder, undefined);

  const claude = { args: [], env: {} };
  cliDriver("claude").addReminder(claude, reminder(root));
  const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks/hooks.json"), "utf8"));
  assert.equal(hooks.hooks.SessionStart.length, 1);
  assert.deepEqual(claude.args, []);
});

test("addInstructions gives OpenCode one more instruction file, once", () => {
  const invalid = () => new Error("invalid");
  const { addInstructions } = cliDriver("opencode");
  const launch = {
    args: [],
    env: { OPENCODE_CONFIG_CONTENT: '{"instructions":["own.md"],"shell":"/bin/sh"}' },
  };
  addInstructions(launch, "/data/hint.md", { invalid });
  addInstructions(launch, "/data/hint.md", { invalid });
  assert.deepEqual(JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT), {
    instructions: ["own.md", "/data/hint.md"],
    shell: "/bin/sh",
  });
  for (const content of ["{", "[]", '{"instructions":"x"}'])
    assert.throws(
      () =>
        addInstructions({ env: { OPENCODE_CONFIG_CONTENT: content } }, "/x", { invalid }),
      /^Error: invalid$/,
    );
  for (const id of ["codex", "claude"])
    assert.equal(cliDriver(id).addInstructions, undefined);
});

test("a session server's tool timeout reaches each CLI's native field", (t) => {
  const root = temporary(t);
  const server = { name: "agentpier_slow", command: "/usr/bin/true", args: [] };
  const codex = { args: [], env: {} };
  cliDriver("codex").addMcpServer(codex, { ...server, toolTimeoutSec: 150 });
  assert.deepEqual(codex.args, [
    "-c",
    'mcp_servers.agentpier_slow={"command"="/usr/bin/true","args"=[],"tool_timeout_sec"=150}',
  ]);
  const opencode = { args: [], env: {} };
  cliDriver("opencode").addMcpServer(opencode, { ...server, toolTimeoutSec: 150 });
  const slow = JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT).mcp.servers;
  assert.deepEqual(slow.agentpier_slow.timeout, { execution: 150000 });
  const claude = { args: [], env: {} };
  cliDriver("claude").addMcpServer(
    claude,
    { ...server, toolTimeoutSec: 150 },
    { pluginFolder: () => root, manifest: manifest("slow"), write: writePrivate },
  );
  const config = JSON.parse(fs.readFileSync(path.join(root, ".mcp.json"), "utf8"));
  assert.equal(config.mcpServers.agentpier_slow.timeout, 150000);
});

test("a server with a URL reaches each CLI over HTTP, the bearer never in argv", (t) => {
  const url = "http://127.0.0.1:4999/session/mcp";
  const bearer = `fixture.${"ab".repeat(32)}`;
  const server = { name: "agentpier_session", url, bearer, toolTimeoutSec: 150 };
  const codex = { args: ["--keep"], env: { HOME: "/home/fixture" } };
  cliDriver("codex").addMcpServer(codex, { ...server, startupTimeoutSec: 20 });
  assert.deepEqual(codex, {
    args: [
      "--keep",
      "-c",
      `mcp_servers.agentpier_session={"url"="${url}","bearer_token_env_var"="AGENTPIER_SESSION_TOKEN","startup_timeout_sec"=20,"tool_timeout_sec"=150}`,
    ],
    env: { HOME: "/home/fixture", AGENTPIER_SESSION_TOKEN: bearer },
  });
  assert.equal(JSON.stringify(codex.args).includes(bearer), false);
  const opencode = { args: [], env: {} };
  cliDriver("opencode").addMcpServer(opencode, server);
  assert.deepEqual(JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT).mcp.servers, {
    agentpier_session: {
      type: "remote",
      url,
      headers: { Authorization: `Bearer ${bearer}` },
      oauth: false,
      disabled: false,
      codemode: false,
      timeout: { execution: 150000 },
    },
  });
  assert.deepEqual(opencode.args, []);
  const root = temporary(t);
  const claude = { args: [], env: {} };
  const plugin = path.join(root, "plugin");
  cliDriver("claude").addMcpServer(claude, server, {
    pluginFolder: () => plugin,
    manifest: manifest("agentpier-session"),
    write: writePrivate,
  });
  assert.deepEqual(claude, { args: ["--plugin-dir", plugin], env: {} });
  const file = path.join(plugin, ".mcp.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
    mcpServers: {
      agentpier_session: {
        type: "http",
        url,
        headers: { Authorization: `Bearer ${bearer}` },
        timeout: 150000,
      },
    },
  });
  assert.equal(fs.statSync(file).mode & 0o077, 0);
});
