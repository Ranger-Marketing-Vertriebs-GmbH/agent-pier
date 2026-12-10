import { serverMessages } from "../../lib/i18n/de.js";
import path from "node:path";
import { pidStart } from "../../../vendor/agentbus/core/proc.js";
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
import { enrollmentFile } from "./vault-enrollment.js";
import { relayProxyScript } from "./ssh-session-config.js";
import { relaySocketFor } from "./vault-relay-wire.js";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
const main = fileURLToPath(new URL("./ssh-mcp.js", import.meta.url));
const supported = (session) =>
  isCodingCli(session?.tool) &&
  session.purpose !== "login" &&
  !session.pipeline?.headless;
// In vault mode the SFTP tools' key sign-in and the console helper run inside the
// session and connect to the vault's socket; both first read the enrollment, which
// also checks its folder. The session can then use, not read, every key of the
// instance, for any host. The relay socket stays granted to the session's own SFTP
// tools; the ProxyCommand helper of plain sftp and scp goes through the server's relay
// door (granted below for every launch). File mode adds nothing (the store grant
// covers the files).
function vaultGrants(keyBackend) {
  if (keyBackend?.mode !== "vault") return [];
  const relay = relaySocketFor(keyBackend.agentSocket);
  return [
    { access: "socket", path: keyBackend.agentSocket },
    {
      access: "read",
      path: path.dirname(keyBackend.enrollment?.file ?? enrollmentFile),
    },
    ...(relay ? [{ access: "socket", path: relay }] : []),
  ];
}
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
    // none is not given the SSH tools at all, because the grants below cannot be
    // narrowed to match — see the comment on the store grant.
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
      // credential out of the session's own capability folder.
      return [
        { access: "allow", path: folder },
        // authorizeSsh re-reads the session record on every call, so a grant
        // that only covers the file present at launch is not enough: a session
        // record is written to a temporary file and renamed into place on every
        // status update, which replaces what a single-file grant named.
        { access: "read", path: path.join(this.dataDir, "sessions") },
        { access: "read", path: process.execPath },
        { access: "read", path: main },
        // Key generation, key import, host scanning and host registration are
        // management tools, and the MCP server forwards those over this socket
        // instead of touching the store. File access to the socket path confers
        // nothing, so it is declared as its own capability.
        { access: "socket", path: sshManagementSocket(this.dataDir) },
        // Plain sftp and scp reach a password access in the vault through the
        // ProxyCommand helper, which connects to the server's relay door.
        { access: "socket", path: sshRelayDoorSocket(this.dataDir) },
        { access: "read", path: relayProxyScript },
        // The whole store, because it cannot be narrowed while the server still
        // starts: SshAccessStore and SshSessions create and chmod their own
        // directories under `<dataDir>/ssh` at module load, before any tool call
        // and before the broker is reachable, and `ssh` then reads the identity
        // files below that root. The MCP server is a child of the sandboxed CLI
        // and can hold no capability the CLI does not also hold, so this grant
        // is what a sandboxed session with the SSH tools costs. Brokering the
        // rest of the store is the only way to narrow it; `docs/sandbox.md`
        // records that as deferred, and the gate above is why a session that can
        // reach no host never pays the price.
        { access: "allow", path: path.join(this.dataDir, "ssh") },
        ...vaultGrants(this.accesses?.keyBackend),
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
        typeof ready.pidStart === "string" &&
        pidStart(ready.pid) === ready.pidStart &&
        Number.isInteger(ready.parentPid) &&
        ready.parentPid > 1 &&
        typeof ready.parentStart === "string" &&
        pidStart(ready.parentPid) === ready.parentStart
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
