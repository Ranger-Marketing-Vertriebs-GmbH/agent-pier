import { serverMessages } from "../../lib/i18n/de.js";
import path from "node:path";
import { parentPid, pidStart } from "../../../vendor/agentbus/core/proc.js";
import { fileURLToPath } from "node:url";
import { privateDirectory, writePrivate, readJSON, problem } from "../../lib/storage.js";
import {
  capabilityFolder,
  issueSshCapability,
  readCapabilityRecord,
  revokeSsh,
  sweepLegacyCapabilities,
} from "./ssh-capability.js";
import { sshManagementSocket, sshRelayDoorSocket } from "./ssh-management-client.js";
import { createSshProjectBinding } from "./ssh-project-scope.js";
import { prepareSshDiscovery } from "./ssh-discovery.js";
import { SFTP_HINT_ENV, SFTP_RELAY_HINT_ENV, SSH_VAULT_HINT_ENV } from "./ssh-hook.js";
import { addGrant } from "../nono/sandbox-grants.js";
import { relayProxyScript } from "./ssh-session-config.js";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
/**
 * Whether the processes `ready` names still run. An MCP server in a sandbox that
 * denies `ps` names no start times: there its process has to run as the child of the
 * parent it names, which this server can read.
 */
function liveChild(ready, sandboxed) {
  if (sandboxed && ready.pidStart === null && ready.parentStart === null)
    return parentPid(ready.pid) === ready.parentPid;
  return (
    typeof ready.pidStart === "string" &&
    pidStart(ready.pid) === ready.pidStart &&
    typeof ready.parentStart === "string" &&
    pidStart(ready.parentPid) === ready.parentStart
  );
}
const main = fileURLToPath(new URL("./ssh-mcp.js", import.meta.url));
const supported = (session) =>
  isCodingCli(session?.tool) &&
  session.purpose !== "login" &&
  !session.pipeline?.headless;
export class SshIntegration {
  constructor({ dataDir, accounts, onProject, accesses }) {
    this.dataDir = path.resolve(dataDir);
    this.accounts = accounts;
    this.onProject = onProject;
    this.accesses = accesses;
    // The old layout kept the plain token in a session-writable folder; running
    // sessions from before the upgrade get their SSH tools back on Reload & resume.
    sweepLegacyCapabilities(this.dataDir);
  }
  async prepare({
    id,
    account,
    cwd,
    launch,
    purpose,
    pipeline,
    sandboxProfile,
    sshAccessIds,
  } = {}) {
    if (purpose === "login" || pipeline?.headless) return launch;
    if (account?.tool === "shell") {
      const project = await createSshProjectBinding(cwd);
      await this.onProject?.(project);
      return {
        ...launch,
        sshTools: { enabled: false, project },
      };
    }
    const selected = this.accounts ? this.accounts.get(account.id) : account;
    if (!supported(selected) || selected.tool !== account.tool)
      throw problem(serverMessages.ssh.unsupportedAccount);
    const args = [...(launch.args || [])],
      env = { ...launch.env };
    let names;
    try {
      names = cliDriver(selected.tool).inlineMcpNames(env);
    } catch {
      throw problem(serverMessages.common.invalidTemporaryOpenCodeConfig, 409);
    }
    if (names.includes("agentpier_ssh"))
      throw problem(serverMessages.ssh.reservedMcpName, 409);
    if (
      args.some(
        (arg) => typeof arg === "string" && arg.startsWith("mcp_servers.agentpier_ssh="),
      )
    )
      throw problem(serverMessages.ssh.reservedMcpName, 409);
    const project = await createSshProjectBinding(cwd);
    await this.onProject?.(project);
    // Every host this session may reach: the ids assigned to it explicitly, plus
    // the ones it inherits from its project. A sandboxed session that can reach
    // none is not given the SSH tools at all: they would only hold sockets and a
    // capability that serve nothing.
    const reachable = new Set([
      ...(sshAccessIds || []),
      ...(this.accesses?.list() || [])
        .filter((access) => access.projectId === project.projectId)
        .map((access) => access.id),
    ]);
    if (sandboxProfile && !reachable.size) return launch;
    // The discovery hint names the sftp tools only when an SFTP host is reachable.
    if (
      (this.accesses?.list() || []).some(
        (access) => access.type === "sftp" && reachable.has(access.id),
      )
    )
      env[SFTP_HINT_ENV] = "1";
    else delete env[SFTP_HINT_ENV];
    // Only an SFTP host behind the vault's relay needs scp -s with older OpenSSH.
    const logins = this.accesses?.relayLogins?.() ?? new Map();
    if ([...logins.keys()].some((accessId) => reachable.has(accessId)))
      env[SFTP_RELAY_HINT_ENV] = "1";
    else delete env[SFTP_RELAY_HINT_ENV];
    // A vault key cannot be downloaded, so the hint does not offer it.
    if (this.accesses?.keyBackend?.mode === "vault") env[SSH_VAULT_HINT_ENV] = "1";
    else delete env[SSH_VAULT_HINT_ENV];
    // The server keeps only the token's digest; the session reads the token from
    // its own generation-specific credential file.
    const { generation, folder, credentialFile } = issueSshCapability(this.dataDir, {
      sessionId: id,
      accountId: selected.id,
      tool: selected.tool,
    });
    const command = {
      command: process.execPath,
      args: [
        main,
        "--data-dir",
        this.dataDir,
        "--socket",
        sshManagementSocket(this.dataDir),
        "--capability",
        credentialFile,
      ],
    };
    try {
      const plugin = path.join(folder, "plugin");
      cliDriver(selected.tool).addMcpServer(
        { args, env },
        { name: "agentpier_ssh", ...command },
        {
          pluginFolder: () => privateDirectory(plugin),
          manifest: {
            name: "agentpier-ssh",
            version: "1.0.0",
            description: "Assigned SSH hosts for this session.",
          },
          write: writePrivate,
        },
      );
      prepareSshDiscovery({ tool: selected.tool, folder: plugin, args, env });
      // The CLI spawns the SSH MCP server itself and it reads its generation
      // credential out of the session's own capability folder. Everything else (the
      // store, the session records, the key vault) it reaches only through the
      // server's sockets below, so no grant names `<dataDir>/ssh`, `<dataDir>/sessions`,
      // the vault enrollment or a vault socket (ssh-session-grants-guard.test.js).
      return [
        { access: "allow", path: folder },
        { access: "read", path: process.execPath },
        { access: "read", path: main },
        // Every tool of the MCP server (the management tools, the host list, the
        // SFTP tools' connections and signatures) goes over this socket instead of
        // touching the store. File access to the socket path confers nothing, so
        // it is declared as its own capability.
        { access: "socket", path: sshManagementSocket(this.dataDir) },
        // Plain sftp and scp reach a password access in the vault through the
        // ProxyCommand helper, which connects to the server's relay door.
        { access: "socket", path: sshRelayDoorSocket(this.dataDir) },
        { access: "read", path: relayProxyScript },
      ].reduce((granted, grant) => addGrant(granted, grant), {
        ...launch,
        args,
        env,
        sshTools: {
          enabled: true,
          generation,
          project,
          home: env.HOME || process.env.HOME,
        },
      });
    } catch (error) {
      this.discard(id);
      throw error;
    }
  }
  discard(id) {
    revokeSsh(this.dataDir, id);
  }
  status(session) {
    const result = { enabled: false, ready: false, state: "unavailable" };
    if (!supported(session) || session.status !== "running") return result;
    result.state = "reload-required";
    try {
      const record = readCapabilityRecord(this.dataDir, session.id);
      if (!record || record.generation !== session.sshTools?.generation) return result;
      Object.assign(result, {
        enabled: true,
        generation: record.generation,
        state: "starting",
      });
      const ready = readJSON(
        path.join(capabilityFolder(this.dataDir, session.id), "ready.json"),
        null,
      );
      if (
        ready?.generation === record.generation &&
        Number.isInteger(ready.pid) &&
        ready.pid > 0 &&
        Number.isInteger(ready.parentPid) &&
        ready.parentPid > 1 &&
        liveChild(ready, Boolean(session.sandbox))
      ) {
        process.kill(ready.pid, 0);
        Object.assign(result, { ready: true, state: "ready" });
      }
    } catch {
      /* Missing capabilities and exited transports are not ready. */
    }
    return result;
  }
}
