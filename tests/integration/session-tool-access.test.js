import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { McpServerStore } from "../../server/features/mcp-servers/mcp-server-store.js";
import {
  SessionToolAccess,
  validToolAccess,
} from "../../server/features/tools/session-tool-access.js";
import {
  SESSION_TOOLS,
  sessionOnlyTool,
  sessionToolList,
} from "../../server/features/tools/session-tools.js";

const id = "11111111-2222-4333-8444-555555555555";

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-tool-access-"));
  const servers = new McpServerStore({ dataDir });
  t.after(() => {
    servers.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const access = new SessionToolAccess({
    dataDir,
    servers,
    home: os.homedir(),
    warn: () => {},
  });
  const row = (tool, name, env = {}, extra = {}) =>
    servers.create(
      {
        name,
        transport: "stdio",
        command: process.execPath,
        args: ["-e", "console.log(process.env.TOOL_SECRET)"],
        env,
        ...extra,
      },
      { managed: { tool } },
    );
  const launch = () => ({ args: [], env: { PATH: process.env.PATH } });
  return { dataDir, servers, access, row, launch };
}

test("a grant names only REA and Craft Anything, in canonical order", () => {
  assert.deepEqual(SESSION_TOOLS, ["rea", "craft-anything"]);
  assert.deepEqual(sessionToolList(undefined), []);
  assert.deepEqual(sessionToolList(["craft-anything", "rea", "rea"]), [
    "rea",
    "craft-anything",
  ]);
  for (const bad of ["rea", ["github"], [1], {}])
    assert.equal(sessionToolList(bad), null);
  assert.throws(() => validToolAccess(["github"]), { status: 400 });
  assert.equal(sessionOnlyTool({ tool: "rea" }), true);
  assert.equal(sessionOnlyTool({ tool: "github-mcp" }), false);
  assert.equal(sessionOnlyTool(null), false);
});

test("only installed tools are available; a launch without a grant is unchanged", (t) => {
  const f = fixture(t);
  assert.deepEqual(f.access.available(), []);
  f.row("rea", "rea");
  assert.deepEqual(f.access.available(), [{ id: "rea" }]);
  const launch = f.launch();
  const prepared = f.access.prepare({
    id,
    account: { tool: "claude" },
    launch,
    tools: [],
  });
  assert.equal(prepared, launch);
  assert.equal(prepared.toolAccess, undefined);
  assert.deepEqual(prepared.args, []);
});

test("Claude Code gets a granted tool as a plugin that runs it from a private spec", (t) => {
  const f = fixture(t);
  f.row("rea", "rea", { TOOL_SECRET: "s3cret" });
  const prepared = f.access.prepare({
    id,
    account: { tool: "claude" },
    launch: f.launch(),
    tools: ["rea"],
  });
  assert.deepEqual(prepared.toolAccess, ["rea"]);
  const plugin = prepared.args[prepared.args.indexOf("--plugin-dir") + 1];
  const config = JSON.parse(fs.readFileSync(path.join(plugin, ".mcp.json"), "utf8"));
  const server = config.mcpServers.rea;
  assert.equal(server.command, process.execPath);
  assert.equal(server.env, undefined);
  const spec = server.args[1];
  assert.match(server.args[0], /session-tool-main\.js$/);
  assert.equal(fs.statSync(spec).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(spec, "utf8")).env, {
    TOOL_SECRET: "s3cret",
  });
  // The launcher runs the row's command with its environment.
  assert.equal(
    execFileSync(server.command, server.args, { encoding: "utf8" }).trim(),
    "s3cret",
  );
  // A sandboxed session may read the spec folder and the launcher.
  assert.ok(JSON.stringify(prepared).includes(f.access.folder(id)));
  f.access.discard(id);
  assert.equal(fs.existsSync(f.access.folder(id)), false);
});

test("Codex and OpenCode get it without the row's values on the command line", (t) => {
  const f = fixture(t);
  f.row(
    "rea",
    "rea",
    { TOOL_SECRET: "s3cret" },
    { startupTimeoutSec: 90, toolTimeoutSec: 600 },
  );
  f.row("craft-anything", "craft-anything");
  const codex = f.access.prepare({
    id,
    account: { tool: "codex" },
    launch: f.launch(),
    tools: ["rea", "craft-anything"],
  });
  const overrides = codex.args.filter((arg) => arg.startsWith("mcp_servers."));
  assert.deepEqual(
    overrides.map((arg) => arg.split("=")[0]),
    ["mcp_servers.rea", "mcp_servers.craft-anything"],
  );
  assert.ok(!codex.args.join(" ").includes("s3cret"));
  // The row's timeouts reach Codex as they did through the old CLI binding.
  assert.match(overrides[0], /"startup_timeout_sec"=90/);
  assert.match(overrides[0], /"tool_timeout_sec"=600/);
  const opencode = f.access.prepare({
    id,
    account: { tool: "opencode" },
    launch: f.launch(),
    tools: ["craft-anything"],
  });
  const inline = JSON.parse(opencode.env.OPENCODE_CONFIG_CONTENT);
  assert.deepEqual(Object.keys(inline.mcp.servers), ["craft-anything"]);
  assert.deepEqual(opencode.toolAccess, ["craft-anything"]);
});

test("a grant of a tool that is not installed is kept but attaches nothing", (t) => {
  const f = fixture(t);
  const prepared = f.access.prepare({
    id,
    account: { tool: "claude" },
    launch: f.launch(),
    tools: ["craft-anything"],
  });
  assert.deepEqual(prepared.toolAccess, ["craft-anything"]);
  assert.deepEqual(prepared.args, []);
  // Never for a sign-in session or a terminal.
  for (const [account, purpose] of [
    [{ tool: "claude" }, "login"],
    [{ tool: "shell" }, undefined],
  ]) {
    const launch = f.launch();
    assert.equal(
      f.access.prepare({ id, account, launch, purpose, tools: ["rea"] }),
      launch,
    );
  }
});
