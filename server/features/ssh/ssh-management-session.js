import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { authorizeSsh } from "./ssh-capability.js";
import {
  sshProblem,
  vaultAccessDenied,
  vaultNoRelay,
  vaultUnreachable,
} from "./ssh-errors.js";
import { sshRelayDoorSocket } from "./ssh-management-client.js";
import { decideAccessSignature, nativeSftpHost } from "./ssh-agent-policy.js";
import { publicKeyBlob } from "./ssh-agent-keys.js";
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
 * The management socket's connection limits (LocalRpcBroker): one session's idle
 * connections must not keep the others out, so a request arrives within 5 s and the
 * cap stays above the request budget.
 */
export const managementBrokerLimits = {
  requestTimeout: 5000,
  maxConnections: 2 * MAX_PENDING,
};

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
// Counts a request once its bearer line is read; idle connections before that count
// only against the broker's connection cap (managementBrokerLimits).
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

const MAX_SIGN_DATA = 8192;
const signRefused = () =>
  sshProblem("SSH_SIGN_REFUSED", serverMessages.ssh.signRefused, 403);

function signInput({ data, flags }) {
  const bytes =
    typeof data === "string" && /^[A-Za-z0-9+/]*={0,2}$/.test(data)
      ? Buffer.from(data, "base64")
      : null;
  const valid =
    bytes &&
    bytes.length >= 1 &&
    bytes.length <= MAX_SIGN_DATA &&
    Number.isInteger(flags) &&
    flags >= 0 &&
    flags <= 0xffffffff;
  if (!valid) throw sshProblem("SSH_INVALID_ARGUMENT", "Invalid SSH tool arguments.");
  return { bytes, flags };
}

/** The key, user and pinned host key of an assigned key SFTP access, or null. */
function signingHost(store, accessId) {
  const row = store.get(accessId);
  if (row?.type !== "sftp" || row.auth !== "key" || row.keyMissing) return null;
  const key = store.keyStore.get(row.keyId);
  return {
    key: { id: row.keyId, publicKey: key.publicKey },
    host: {
      username: row.username,
      keyBlob: publicKeyBlob(key.publicKey),
      hostKeyBlob: publicKeyBlob(row.hostKey),
      // No Legacy switch for SFTP: SHA-1 and small RSA keys as the built-in client allows.
      legacy: true,
    },
  };
}

/**
 * Signs one SFTP key sign-in of an access assigned to the session: `data` (base64) must
 * be a userauth request for that access's user, key and host key (decideAccessSignature).
 * Answers the agent signature blob in base64, never the key id. Every refusal is
 * SSH_SIGN_REFUSED without its reason; a vault that does not answer stays
 * SSH_VAULT_UNREACHABLE, one that refuses the access key SSH_VAULT_ACCESS_DENIED.
 */
async function sign(management, capability, input, signal) {
  const { bytes, flags } = signInput(input);
  let assigned;
  try {
    assigned = await assignedToSession(management, capability, input.accessId, signal);
  } catch (error) {
    // An unknown access is not assigned either; capability problems stay as they are.
    if (error?.status === 404) throw signRefused();
    throw error;
  }
  if (!assigned) throw signRefused();
  const { store } = management;
  let target;
  try {
    target = signingHost(store, input.accessId);
  } catch {
    throw signRefused();
  }
  if (!target) throw signRefused();
  const decision = decideAccessSignature({
    host: target.host,
    keyBlob: target.host.keyBlob,
    data: bytes,
    flags,
  });
  if (!decision.ok) throw signRefused();
  let signature;
  try {
    signature = await store.keyBackend.sign(target.key, bytes, flags, {
      allowSha1: target.host.legacy,
      keyBlob: target.host.keyBlob,
    });
  } catch (error) {
    if (error?.code === "SSH_VAULT_UNREACHABLE") throw vaultUnreachable();
    if (error?.code === "SSH_VAULT_ACCESS_DENIED") throw vaultAccessDenied();
    throw signRefused();
  }
  return { signature: Buffer.from(signature).toString("base64") };
}

const notBound = () => problem(serverMessages.ssh.accessNotBound, 403);

/**
 * Whether `accessId` is assigned to the capability's session or inherited from its
 * project, checked again after the (possibly slow) project lookup so that a stop, a
 * revocation or a move to another project during it wins.
 */
async function assignedToSession(management, capability, accessId, signal) {
  const { session, project } = await management.context(capability, signal);
  const { dataDir, grants, store } = management;
  // The project context() validated feeds the grants: one Git lookup per request.
  if (!grants.effectiveIn(session, project).includes(accessId)) return false;
  const current = authorizeSsh(dataDir, capability);
  const projectId = current.sshTools?.project?.projectId;
  const inherited = Boolean(projectId) && store.get(accessId).projectId === projectId;
  return inherited || grants.assigned(current).includes(accessId);
}

/**
 * How the session's `sftp_*` tools sign in to an assigned SFTP host: `sign` (a key
 * host; the server signs each sign-in, `sign`), `door` (a password in the vault, through
 * the relay door with the relay login the server derives) or `password` (a password
 * still in a file, the one credential that is handed out, and only for an assigned
 * host). Never the key id, a key path, a private key or a vault socket.
 */
async function sftpConnectionAnswer(management, capability, { accessId }, signal) {
  if (typeof accessId !== "string") throw notBound();
  let assigned;
  try {
    assigned = await assignedToSession(management, capability, accessId, signal);
  } catch (error) {
    // An unknown access is not assigned either; capability problems stay as they are.
    if (error?.status === 404) throw notBound();
    throw error;
  }
  if (!assigned) throw notBound();
  const { store, dataDir } = management;
  const row = store.get(accessId);
  if (row.type !== "sftp")
    throw sshProblem("SSH_HOST_TYPE", serverMessages.ssh.sshOnly, 409);
  const connection = store.sftpConnection(accessId);
  const answer = {
    revision: connection.revision,
    host: connection.host,
    port: connection.port,
    username: connection.username,
    hostKey: connection.hostKey,
    remoteRoot: connection.remoteRoot,
  };
  if (connection.agent)
    return { ...answer, auth: "sign", publicKey: connection.agent.publicKey };
  if (!connection.relay)
    return { ...answer, auth: "password", password: connection.password };
  let relay;
  try {
    relay = await connection.relay.info();
  } catch {
    throw vaultUnreachable();
  }
  if (!relay) throw vaultNoRelay();
  return {
    ...answer,
    auth: "door",
    door: { socket: sshRelayDoorSocket(dataDir), hostKey: relay.hostKey },
    login: connection.relay.login,
  };
}

/** Whether the session may still use `accessId` at `revision` (running SFTP jobs). */
async function authorize(management, capability, { accessId, revision }, signal) {
  if (typeof accessId !== "string") return { allowed: false };
  try {
    if (!(await assignedToSession(management, capability, accessId, signal)))
      return { allowed: false };
    return { allowed: management.store.revision(accessId) === revision };
  } catch (error) {
    // A revoked capability or a stopped session stays the 403 problem.
    if (error?.status === 403 || error?.code === "SSH_UNAVAILABLE") throw error;
    return { allowed: false };
  }
}

/** Answers one of `sessionRequests` for the capability's session. */
export async function sessionRequest(management, capability, name, input, signal) {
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
  if (name === "sign") return sign(management, capability, input, signal);
  if (name === "sftp_connection")
    return sftpConnectionAnswer(management, capability, input, signal);
  if (name === "authorize") return authorize(management, capability, input, signal);
  throw sshProblem("SSH_INVALID_ARGUMENT", "Unknown SSH management tool.");
}
