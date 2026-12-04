import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serverMessages } from "../../lib/i18n/de.js";
import { privateDirectory, problem, writePrivate } from "../../lib/storage.js";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { stdioGrants } from "../mcp-servers/cli-grants.js";
import { addGrant } from "../nono/sandbox-grants.js";
import { SESSION_TOOLS, sessionToolList } from "./session-tools.js";

const main = fileURLToPath(new URL("./session-tool-main.js", import.meta.url));

/** The granted tools in a request's `toolAccess`; anything else is refused (400). */
export function validToolAccess(value) {
  const list = sessionToolList(value);
  if (!list) throw problem(serverMessages.sessions.invalidOptions);
  return list;
}

/**
 * REA and Craft Anything for the sessions granted them (AGENTPIER-521): their managed
 * MCP rows are bound to no CLI, and a granted launch gets exactly those rows as its
 * own MCP servers. Each runs through session-tool-main.js from a private spec file in
 * `<dataDir>/session-tools/<session id>`, so the row's environment stays off the
 * command line, and a sandboxed session is granted what the row runs.
 */
export class SessionToolAccess {
  constructor({ dataDir, servers, home = os.homedir(), warn = console.warn }) {
    Object.assign(this, { dataDir, servers, warn });
    this.protectedDirs = { home, dataDir };
  }
  folder(id) {
    return path.join(this.dataDir, "session-tools", id);
  }
  /** Tool `tool`'s row when it is installed and ready to run, else null. */
  definition(tool) {
    const id = this.servers?.managed?.byTool(tool);
    if (!id) return null;
    const definition = this.servers.definitions().find((item) => item.id === id);
    if (
      !definition ||
      definition.transport !== "stdio" ||
      definition.args === null ||
      (definition.packageStatus !== undefined && definition.packageStatus !== "ready")
    )
      return null;
    return definition;
  }
  /** The tools a session can be granted now: `[{ id }]`, installed and ready. */
  available() {
    return SESSION_TOOLS.filter((tool) => this.definition(tool)).map((id) => ({ id }));
  }
  /**
   * Attaches the granted tools of `tools` (validToolAccess) to the launch of coding
   * session `id`. A grant of a tool that is not installed is kept on the session (it
   * applies once the tool is back, at the next reload) but attaches nothing now.
   * Returns the launch with `toolAccess`, the grant to record.
   */
  prepare({ id, account, launch, purpose, tools = [] }) {
    this.discard(id);
    if (purpose === "login" || !isCodingCli(account?.tool) || !tools.length)
      return launch;
    const args = [...(launch.args || [])],
      env = { ...launch.env };
    const attached = [];
    for (const tool of tools) {
      const definition = this.definition(tool);
      if (!definition) continue;
      const folder = privateDirectory(this.folder(id));
      const spec = path.join(folder, `${tool}.json`);
      const secrets = this.servers.secrets(definition.id);
      writePrivate(spec, {
        command: definition.command,
        args: definition.args,
        env: { ...secrets.env },
        ...(definition.cwd ? { cwd: definition.cwd } : {}),
      });
      cliDriver(account.tool).addMcpServer(
        { args, env },
        {
          name: definition.name,
          command: process.execPath,
          args: [main, spec],
          ...(definition.startupTimeoutSec
            ? { startupTimeoutSec: definition.startupTimeoutSec }
            : {}),
          ...(definition.toolTimeoutSec
            ? { toolTimeoutSec: definition.toolTimeoutSec }
            : {}),
        },
        {
          pluginFolder: () => privateDirectory(path.join(folder, `${tool}-plugin`)),
          manifest: {
            name: `agentpier-${tool}`,
            version: "1.0.0",
            description: "A managed tool granted to this session.",
          },
          write: writePrivate,
        },
      );
      attached.push(definition);
    }
    let next = { ...launch, args, env, toolAccess: [...tools] };
    if (!attached.length) return next;
    for (const grant of [
      { access: "read", path: this.folder(id) },
      { access: "read", path: process.execPath },
      { access: "read", path: main },
    ])
      next = addGrant(next, grant);
    try {
      for (const grant of stdioGrants(attached, {
        pathEnv: launch.env?.PATH ?? "",
        ...this.protectedDirs,
        warn: this.warn,
      }))
        next = addGrant(next, grant);
    } catch (error) {
      this.warn(
        `Sandbox grants of a granted tool are missing (${error?.code || "error"}).`,
      );
    }
    return next;
  }
  /** The session's spec files go (a stop, a failed launch, a reload's new ones). */
  discard(id) {
    if (typeof id !== "string" || !id) return;
    fs.rmSync(this.folder(id), { recursive: true, force: true });
  }
}
