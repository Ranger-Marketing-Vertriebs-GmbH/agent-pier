import fs from "node:fs/promises";
import { readFileSync } from "node:fs";
import https from "node:https";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { parse as parseToml } from "smol-toml";
import { capabilityDirectory } from "../../server/features/mcp/session-capability.js";
import { cliDriver } from "../../server/features/clis/drivers.js";

export const selection = (scopes = ["catalog:read", "runs:read"]) => ({
  scopes,
  currentProject: true,
  projectIds: [],
  accountIds: ["local-codex"],
  connectionIds: [],
});
export async function issue(
  f,
  {
    tool = "codex",
    choices = selection(),
    id = randomUUID(),
    session: extra = {},
    env = {},
  } = {},
) {
  const account = f.application.accounts.get(`local-${tool}`);
  const launch = await f.application.sessionMcp.prepare({
    id,
    account,
    cwd: f.project,
    launch: { args: [], env: { ...env } },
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
 * The URL, bearer and trusted certificate file a launch gives `tool` for `name`
 * through the session tools door, read from where each CLI finds them: Codex's
 * override and launch variables, Claude Code's plugin `.mcp.json`, OpenCode's inline
 * configuration, and the CLI's extra-CA variable.
 */
export async function doorEntry(tool, launch, name = "agentpier_session") {
  const caFile = launch.env[cliDriver(tool).extraCaVariable];
  if (tool === "codex") {
    const override = launch.args.find((a) => a.startsWith(`mcp_servers.${name}=`));
    const entry = parseToml(override).mcp_servers[name];
    return {
      entry,
      url: entry.url,
      bearer: launch.env[entry.bearer_token_env_var],
      caFile,
    };
  }
  const entry =
    tool === "claude"
      ? JSON.parse(
          await fs.readFile(
            path.join(launch.args[launch.args.indexOf("--plugin-dir") + 1], ".mcp.json"),
            "utf8",
          ),
        ).mcpServers[name]
      : JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT).mcp.servers[name];
  return {
    entry,
    url: entry.url,
    bearer: entry.headers?.Authorization?.replace(/^Bearer /, ""),
    caFile,
  };
}

/**
 * A fetch that trusts only the certificate in `caFile`, like a CLI whose extra-CA
 * variable names the door's certificate (Node's own fetch takes no CA of its own).
 */
export function pinnedFetch(caFile) {
  const ca = readFileSync(caFile);
  return (url, init = {}) =>
    new Promise((resolve, reject) => {
      const request = https.request(
        url,
        {
          method: init.method || "GET",
          headers: Object.fromEntries(new Headers(init.headers)),
          signal: init.signal,
          ca,
          agent: false,
        },
        (response) => {
          const chunks = [];
          response.on("data", (chunk) => chunks.push(chunk));
          response.once("error", reject);
          response.once("end", () => {
            const headers = new Headers();
            for (let i = 0; i < response.rawHeaders.length; i += 2)
              headers.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
            const empty = [204, 205, 304].includes(response.statusCode);
            resolve(
              new Response(empty ? null : Buffer.concat(chunks), {
                status: response.statusCode,
                headers,
              }),
            );
          });
        },
      );
      request.once("error", reject);
      request.end(init.body);
    });
}

/**
 * An MCP client that reaches the door like a CLI does: streamable HTTP, a bearer, and
 * only the door's certificate file as trust.
 */
export async function connectDoor(t, { url, bearer, caFile }) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: { authorization: `Bearer ${bearer}` } },
    fetch: pinnedFetch(caFile),
  });
  const client = new Client({ name: "fixture", version: "1" });
  t.after(() => client.close());
  await client.connect(transport);
  return client;
}
