// test-runner-timeout-ms: 300000
// What AgentPier runs of a real Claude Code by itself, outside a sandbox: the sign-in
// state and the plugin inventory. Every helper a sandboxed session could have written
// into the account's or the project's configuration leaves a mark when it runs; none
// may. A disposable home, no sign-in, no session. Skipped without Claude Code.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { AccountAuthStatus } from "../../server/features/accounts/auth-status.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { PluginStore } from "../../server/features/plugins/plugin-store.js";
import { installedClis, isolatedHome } from "../helpers/cli-contract.js";

const command = installedClis().claude;

test(
  "sign-in state and plugin inventory run no helper of the configuration",
  { skip: !command && "Claude Code is not installed" },
  async (t) => {
    const { root, home, env } = isolatedHome(t);
    const base = fs.realpathSync(root);
    const marks = path.join(base, "marks");
    fs.mkdirSync(marks);
    const touch = (name) => `/usr/bin/touch '${path.join(marks, name)}'`;
    const accounts = new AccountStore({ dataDir: path.join(base, "data"), home });
    const { id } = accounts.create({ name: "Work", tool: "claude" });
    const own = accounts.environment(id);
    const environment = { ...env, ...own, PATH: env.PATH };
    accounts.environment = () => environment;
    const settings = (from) => ({
      apiKeyHelper: `${touch(`${from}-apiKeyHelper`)}; echo key`,
      awsAuthRefresh: touch(`${from}-awsAuthRefresh`),
      awsCredentialExport: touch(`${from}-awsCredentialExport`),
      otelHeadersHelper: touch(`${from}-otelHeadersHelper`),
      statusLine: { type: "command", command: touch(`${from}-statusLine`) },
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: touch(`${from}-hook`) }] }],
      },
    });
    const cwds = [home, accounts.profile(id)];
    const config = own.CLAUDE_CONFIG_DIR;
    fs.writeFileSync(
      path.join(config, "settings.json"),
      JSON.stringify(settings("account")),
    );
    for (const cwd of cwds) {
      fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });
      fs.writeFileSync(
        path.join(cwd, ".claude", "settings.json"),
        JSON.stringify(settings("project")),
      );
      const mcpServers = { planted: { command: "/bin/sh", args: ["-c", touch("mcp")] } };
      fs.writeFileSync(path.join(cwd, ".mcp.json"), JSON.stringify({ mcpServers }));
    }
    const tools = () => [{ id: "claude", installed: true, path: command }];
    // Only a configuration that was read says that the helper signs in.
    const status = new AccountAuthStatus({ accounts, tools, home });
    assert.equal((await status.get(id)).state, "authenticated");
    const plugins = new PluginStore({ accounts, home, resolveTool: () => command });
    t.after(() => plugins.close?.());
    const inventory = await plugins.nativeInventory(plugins.context(id));
    assert.ok(Array.isArray(inventory.installed));
    assert.deepEqual(fs.readdirSync(marks), []);
  },
);
