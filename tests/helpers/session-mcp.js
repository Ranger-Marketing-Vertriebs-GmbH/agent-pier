import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { parse as parseToml } from "smol-toml";
import { capabilityDirectory } from "../../server/features/mcp/session-capability.js";

export const selection = (scopes = ["catalog:read", "runs:read"]) => ({
  scopes,
  currentProject: true,
  projectIds: [],
  accountIds: ["local-codex"],
  connectionIds: [],
});
export async function issue(
  f,
  { tool = "codex", choices = selection(), id = randomUUID(), session: extra = {} } = {},
) {
  const account = f.application.accounts.get(`local-${tool}`);
  const launch = await f.application.sessionMcp.prepare({
    id,
    account,
    cwd: f.project,
    launch: { args: [], env: {} },
    selection: choices,
  });
  const session = await f.application.sessions.create({
    ...launch,
    id,
    name: "Disposable MCP session",
    tool,
    accountId: account.id,
    cwd: f.project,
    command: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
    ...extra,
  });
  const directory = capabilityDirectory(f.dataDir, id);
  const file = path.join(directory, `${launch.agentpierTools.generation}.json`);
  const { token } = JSON.parse(await fs.readFile(file, "utf8"));
  return { session, launch, file, token };
}
export async function connect(t, f, issued) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      new URL("../../server/features/mcp/session-stdio.js", import.meta.url).pathname,
      "--socket",
      f.application.sessionMcp.socketPath,
      "--capability",
      issued.file,
    ],
    stderr: "pipe",
  });
  const client = new Client({ name: "fixture", version: "1" });
  t.after(() => client.close());
  await client.connect(transport);
  return client;
}
/**
 * The URL and bearer a launch gives `tool` for `name` through the session tools door,
 * read from where each CLI finds them: Codex's override and launch variable, Claude
 * Code's plugin `.mcp.json`, OpenCode's inline configuration.
 */
export async function doorEntry(tool, launch, name = "agentpier_session") {
  if (tool === "codex") {
    const override = launch.args.find((a) => a.startsWith(`mcp_servers.${name}=`));
    const entry = parseToml(override).mcp_servers[name];
    return { entry, url: entry.url, bearer: launch.env[entry.bearer_token_env_var] };
  }
  const entry =
    tool === "claude"
      ? JSON.parse(
          await fs.readFile(
            path.join(launch.args[launch.args.indexOf("--plugin-dir") + 1], ".mcp.json"),
            "utf8",
          ),
        ).mcpServers[name]
      : JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT).mcp[name];
  return {
    entry,
    url: entry.url,
    bearer: entry.headers?.Authorization?.replace(/^Bearer /, ""),
  };
}
/** An MCP client that reaches the door like a CLI does: streamable HTTP, a bearer. */
export async function connectDoor(t, { url, bearer }) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${bearer}` } },
  });
  const client = new Client({ name: "fixture", version: "1" });
  t.after(() => client.close());
  await client.connect(transport);
  return client;
}
