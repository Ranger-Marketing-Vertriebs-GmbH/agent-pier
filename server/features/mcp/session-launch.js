import { serverMessages } from "../../lib/i18n/de.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { privateFolder, problem, writePrivateText } from "../../lib/storage.js";
import { cliDriver } from "../clis/drivers.js";
import { addGrant } from "../nono/sandbox-grants.js";
const main = fileURLToPath(new URL("./session-stdio.js", import.meta.url));

/**
 * Adds `agentpier_session` to the launch: by URL through the session tools door when
 * `door` ({ url, port, bearer }) is given, else as the stdio bridge the CLI spawns.
 */
export function sessionMcpLaunch(launch, tool, folder, capability, socketPath, door) {
  const args = [...(launch.args || [])],
    env = { ...launch.env };
  const server = door
    ? { url: door.url, bearer: door.bearer }
    : {
        command: process.execPath,
        args: [main, "--socket", socketPath, "--capability", capability],
      };
  if (
    args.some(
      (arg) =>
        typeof arg === "string" && arg.startsWith("mcp_servers.agentpier_session="),
    )
  )
    throw problem(serverMessages.mcp.reservedSessionMcpName, 409);
  try {
    if (cliDriver(tool).inlineMcpNames(env).includes("agentpier_session")) throw Error();
  } catch {
    throw problem(serverMessages.mcp.invalidOpenCodeMcpConfig, 409);
  }
  cliDriver(tool).addMcpServer(
    { args, env },
    // agent_ask holds a call for up to about two minutes (askWaitMs); every CLI
    // waits longer than that, Codex's 60 s default would drop it first.
    { name: "agentpier_session", ...server, toolTimeoutSec: 150 },
    {
      // The session may write its folder: create each folder without following a
      // link planted there, and write files under fresh names (no link followed).
      pluginFolder: () => {
        const plugin = privateFolder(path.join(folder, "plugin"));
        privateFolder(path.join(plugin, ".claude-plugin"));
        return plugin;
      },
      manifest: {
        name: "agentpier-session",
        version: "1.0.0",
        description: "Session-scoped AgentPier tools.",
      },
      write: (file, value) =>
        writePrivateText(file, JSON.stringify(value, null, 2) + "\n"),
    },
  );
  // The CLI spawns the stdio bridge itself; only here is its script path in hand. A
  // sandbox that blocks the network still reaches the door's loopback port.
  return addGrant(
    {
      ...launch,
      args,
      env,
      ...(door
        ? { openPorts: [...new Set([...(launch.openPorts || []), door.port])] }
        : {}),
    },
    { access: "read", path: main },
  );
}
