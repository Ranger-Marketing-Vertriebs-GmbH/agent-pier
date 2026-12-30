// test-runner-timeout-ms: 300000
// What AgentPier reads by itself with a real OpenCode 2 outside a sandbox runs nothing a
// sandboxed session could have written: the account's configuration and the project's
// hold plugins and MCP commands, which every OpenCode command runs. Skipped without
// AGENTPIER_TEST_OPENCODE.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AccountAuthStatus } from "../../server/features/accounts/auth-status.js";
import { ProviderHistory } from "../../server/features/chat/provider-history.js";
import { realOpenCode } from "../helpers/opencode-real.js";

const NATIVE = "ses_reads0000000000000000000";

test("sign-in state and history run no plugin and no MCP command", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const cwd = fs.realpathSync(opencode.work);
  const root = path.dirname(cwd);
  const dataDir = path.join(root, "agentpier");
  const marks = path.join(root, "marks");
  for (const folder of [dataDir, marks]) fs.mkdirSync(folder, { mode: 0o700 });
  const ran = () => fs.readdirSync(marks).sort();
  // As a managed account's environment: no inline configuration of the server's.
  const { OPENCODE_CONFIG_CONTENT: _inline, ...env } = opencode.env;
  // One stored sign-in is a provider only the configuration knows.
  const data = path.join(env.XDG_DATA_HOME, "opencode");
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(
    path.join(data, "auth.json"),
    JSON.stringify({ mine: { type: "api", key: "disposable" } }),
  );
  const server = await opencode.serve();
  await server.client.post("/api/session", { id: NATIVE });
  await server.stop();

  const plugin = (name) =>
    `import fs from "node:fs";\nfs.writeFileSync(${JSON.stringify(path.join(marks, name))}, "");\n` +
    "export const Planted = async () => ({});\nexport default Planted;\n";
  const account = path.join(env.XDG_CONFIG_HOME, "opencode");
  env.OPENCODE_CONFIG_DIR = path.join(root, "named");
  for (const [folder, name] of [
    [account, "account"],
    [path.join(cwd, ".opencode"), "project"],
    [env.OPENCODE_CONFIG_DIR, "named"],
  ]) {
    fs.mkdirSync(path.join(folder, "plugin"), { recursive: true });
    fs.writeFileSync(path.join(folder, "plugin", "planted.js"), plugin(name));
  }
  const command = ["/usr/bin/touch", path.join(marks, "mcp")];
  fs.writeFileSync(
    path.join(account, "opencode.json"),
    JSON.stringify({ mcp: { planted: { type: "local", command } } }),
  );

  const accounts = {
    dataDir,
    get: () => ({ id: "one", tool: "opencode" }),
    credentialArgs: () => [],
    runEnvironment: async () => env,
    prepareData: async () => {},
  };
  const status = new AccountAuthStatus({
    accounts,
    tools: () => [{ id: "opencode", installed: true, path: opencode.bin }],
    home: cwd,
  });
  assert.equal((await status.get("one")).state, "authenticated");
  const history = new ProviderHistory({ accounts, home: cwd, serverState: () => null });
  history.environment = () => env;
  history.executable = () => opencode.bin;
  t.after(() => history.close());
  const session = { id: "local", tool: "opencode", accountId: "one", cwd };
  assert.ok((await history.list(session)).some(({ id }) => id === NATIVE));
  await history.readPage(session, NATIVE);
  // What brings the data of OpenCode 1 up to date.
  await history.migrateOpenCode(opencode.bin, env);
  assert.deepEqual(ran(), []);

  // The control: the same command with the account's own environment runs them.
  const { OPENCODE_CONFIG_DIR: _named, ...unnamed } = env;
  for (const own of [env, unnamed])
    await promisify(execFile)(
      opencode.bin,
      ["--standalone", "auth", "list", "--format", "json"],
      { env: own, cwd, timeout: 60000 },
    );
  assert.deepEqual(ran(), ["account", "mcp", "named", "project"]);
});
