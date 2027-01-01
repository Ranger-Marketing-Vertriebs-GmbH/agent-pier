import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { alive } from "../helpers/background-exec.js";

// What an OpenCode session gets from AgentPier: its tools as MCP servers in the inline
// configuration (no plugin), instructions, and no permission rule.
test("an OpenCode launch holds AgentPier's four MCP servers and no permission rule", async (t) => {
  const f = await applicationFixture(t);
  const app = f.application;
  const seen = path.join(f.root, "inline.json");
  const program = path.join(f.root, "opencode-stub.cjs");
  fs.writeFileSync(
    program,
    `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(seen + ".tmp")}, process.env.OPENCODE_CONFIG_CONTENT);
fs.renameSync(${JSON.stringify(seen + ".tmp")}, ${JSON.stringify(seen)});
setInterval(() => {}, 1000);
`,
    { mode: 0o700 },
  );
  const user = { permissions: [{ action: "*", resource: "*", effect: "ask" }] };
  app.accounts.command = async () => ({
    command: program,
    args: [],
    env: {
      HOME: f.home,
      PATH: path.dirname(process.execPath),
      OPENCODE_CONFIG_CONTENT: JSON.stringify(user),
    },
    launchMode: "default",
  });
  const account = app.accounts.create({ name: "one", tool: "opencode" });
  const session = await app.launch({
    accountId: account.id,
    cwd: f.project,
    agentpierTools: true,
  });
  for (const end = Date.now() + 15000; !fs.existsSync(seen) && Date.now() < end;)
    await new Promise((resolve) => setTimeout(resolve, 50));
  const config = JSON.parse(fs.readFileSync(seen, "utf8"));
  const { servers } = config.mcp;
  assert.deepEqual(Object.keys(servers).sort(), [
    "agentpier_agentbus",
    "agentpier_memory",
    "agentpier_session",
    "agentpier_ssh",
  ]);
  for (const [name, server] of Object.entries(servers)) {
    assert.equal(server.disabled, false, name);
    assert.equal(server.codemode, false, name);
  }
  assert.equal(config.plugin, undefined);
  assert.equal(config.plugins, undefined);
  // Read last by OpenCode, a rule here would override the user's own.
  assert.deepEqual(config.permissions, user.permissions);
  assert.equal(config.instructions.length, 1);
  assert.match(config.instructions[0], /\/secrets\/sessions\/[^/]+\/hint\.md$/);
  // The launch ends a moment after the session's terminal: nothing may outlive the test.
  const pane = ["display-message", "-p", "-t", `${app.sessions.target(session.id)}:0.0`];
  const launcher = Number(await app.sessions.tmux([...pane, "#{pane_pid}"]));
  assert.ok(alive(launcher));
  await app.sessions.stop(session.id);
  for (const end = Date.now() + 15000; alive(launcher) && Date.now() < end;)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(alive(launcher), false);
});
