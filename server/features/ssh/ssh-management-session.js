import { authorizeSsh } from "./ssh-capability.js";
import { sshProblem } from "./ssh-errors.js";
import { nativeSftpHost } from "./ssh-agent-policy.js";
import { helperCommand } from "./ssh-sessions.js";
import { readSessionAliases } from "./ssh-session-config.js";
import { sftpRecordFields } from "../sftp/sftp-session-audit.js";

/** Every request of the management socket and the fields its input may carry. */
export const managementFields = {
  ssh_list_keys: ["page"],
  ssh_generate_key: ["name", "requestId"],
  ssh_import_key: ["name", "sourcePath", "requestId"],
  ssh_get_public_key: ["keyId"],
  ssh_scan_host: ["host", "port"],
  ssh_register_host: [
    "name",
    "host",
    "port",
    "username",
    "keyId",
    "hostKey",
    "trustSource",
    "requestId",
  ],
  ssh_test_host: ["accessId"],
  // Audit rows of the session's own sftp tools (sftp-session-audit.js); no CLI tool.
  sftp_record: sftpRecordFields,
  // The session's SSH MCP server asks these instead of reading the store itself.
  session: [],
  list_hosts: [],
  authorize: ["accessId", "revision"],
  sftp_connection: ["accessId"],
  sign: ["accessId", "data", "flags"],
};

/** Requests about the session itself; they never rebind its project. */
export const sessionRequests = new Set([
  "session",
  "list_hosts",
  "authorize",
  "sftp_connection",
  "sign",
]);

const MAX_PENDING = 256;
const MAX_SESSION_PENDING = 8;

/**
 * Whether another request fits: 256 at once in total and 8 of one session, so one
 * session cannot exhaust the socket. Callers without a session count only in total.
 */
export function withinBudget(management, sessionId) {
  if (management.closing || management.pending.size >= MAX_PENDING) return false;
  return (
    sessionId === undefined ||
    (management.sessionPending.get(sessionId) ?? 0) < MAX_SESSION_PENDING
  );
}
export function countPending(management, sessionId, delta) {
  if (sessionId === undefined) return;
  const count = (management.sessionPending.get(sessionId) ?? 0) + delta;
  if (count > 0) management.sessionPending.set(sessionId, count);
  else management.sessionPending.delete(sessionId);
}

const unavailable = {
  via: "unavailable",
  reason:
    "This session has no SSH agent alias for the host. Check the session's SSH accesses dialog; Reload & resume may help.",
};

/**
 * How the session reaches one host: native with its alias, the helper or sftp_* tools.
 * An SFTP host has an alias only as a native key host or a password host the vault's
 * relay signs in for (ssh-session-agents.js); never with an allowed remote folder.
 */
function hostUse(row, alias, helper) {
  if (row.type === "sftp") {
    const native = nativeSftpHost(row) || (row.auth === "password" && !row.remoteRoot);
    return alias && native
      ? { via: "sftp", command: `sftp ${alias}` }
      : { via: "sftp_tools" };
  }
  if (row.interactiveShell)
    return { via: "helper", command: `${helper(row.id)} -- <remote command>` };
  return alias ? { via: "ssh", command: `ssh ${alias}` } : unavailable;
}

/** The hosts assigned to the session or inherited from its project, with their use. */
async function listHosts(management, capability, signal) {
  const { session } = await management.context(capability, signal);
  const { dataDir, grants, store } = management;
  const inherited = new Set(await grants.inherited(session));
  // Discovery yields to Git; a stop, revocation or new grant may land meanwhile.
  const current = authorizeSsh(dataDir, capability);
  const explicit = new Set(grants.assigned(current));
  const hosts = store.list();
  // Ownership can change meanwhile too.
  for (const host of hosts)
    if (host.projectId !== current.sshTools?.project?.projectId)
      inherited.delete(host.id);
  const assigned = new Set([...explicit, ...inherited]);
  // The session agent's aliases (ssh-session-agents.js); none without an agent.
  const aliases = readSessionAliases(dataDir, current.id);
  const helper = (id) => helperCommand(dataDir, current.id, id);
  return {
    hosts: hosts
      .filter((host) => assigned.has(host.id))
      .map((row) => {
        const { id, name, host, port, username, hostFingerprint, ...rest } = row;
        const alias = Object.hasOwn(aliases, id) ? aliases[id] : undefined;
        const use = hostUse(row, alias, helper);
        return {
          accessId: id,
          name,
          host,
          port,
          username,
          hostFingerprint,
          type: rest.type === "sftp" ? "sftp" : "ssh",
          remoteRoot: rest.type === "sftp" ? (rest.remoteRoot ?? null) : null,
          ...(rest.legacyAlgorithms ? { legacyAlgorithms: true } : {}),
          ...(rest.interactiveShell ? { interactiveShell: true } : {}),
          ...(["ssh", "sftp"].includes(use.via) ? { alias } : {}),
          use,
          assignment: { project: inherited.has(id), explicit: explicit.has(id) },
        };
      }),
  };
}

/** Answers one of `sessionRequests` for the capability's session. */
export async function sessionRequest(management, capability, name, signal) {
  if (name === "session") {
    const { session, project } = await management.context(capability, signal);
    return {
      sessionId: session.id,
      generation: session.sshTools.generation,
      projectId: project.projectId,
      launchPath: project.launch.path,
    };
  }
  if (name === "list_hosts") return listHosts(management, capability, signal);
  throw sshProblem("SSH_INVALID_ARGUMENT", "Unknown SSH management tool.");
}
