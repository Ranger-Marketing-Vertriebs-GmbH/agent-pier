// The one-shot SSH agent of one `ssh` the server itself starts in vault mode (Test
// connection, the agents' ssh_execute: SshAccessStore.connection). OpenSSH cannot send
// the vault's access key, so it never talks to the vault socket: it is pointed at this
// private socket, which serves one key for one host and user and signs through the
// server's own key backend. With OpenSSH 8.9+ (session-bind) a signature needs a bind
// to the host's pinned key; only an older or unknown client, which sends no bind, gets
// one limited to that host's user and key (as the session agent, an unknown version
// counts as one without the bind). The socket takes one connection, lives at most
// `lifetimeMs` and is removed on close.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { privateDirectory } from "../../lib/storage.js";
import { agentHosts } from "./ssh-agent-policy.js";
import {
  agentSocketLocation,
  newAgentToken,
  SessionAgentSocket,
} from "./ssh-agent-socket.js";
import { keyNotInVault, sshProblem } from "./ssh-errors.js";
import { detectOpenSsh, supportsSessionBind } from "./ssh-openssh-version.js";
import { codedError, tokenPattern } from "./ssh-agent-shared.js";
import { sshPhysicalRoot } from "./ssh-root.js";
import { removeBelow } from "./ssh-session-agent-files.js";

/** The owner name of call agents in agentSocketLocation (never a session id). */
export const CALL_AGENT_OWNER = "server-call";
/** Sign-in happens within seconds; a hung `ssh` cannot keep its agent longer. */
export const CALL_AGENT_LIFETIME_MS = 120_000;
/** Call agents open at once in this process; one more is refused as busy. */
export const MAX_CALL_AGENTS = 32;

let open = 0;
const swept = new Set();
// The installed `ssh` the call agents serve, read once per process.
let installed = null;
const installedOpenSsh = () => (installed ??= detectOpenSsh());

// `<data>/ssh/call-agents/<token>`: one empty file per open call agent, so a start
// after a crash finds and removes the socket folders it left behind.
const markerFolder = (dataDir) => path.join(sshPhysicalRoot(dataDir), "call-agents");

function location(dataDir, token, home, warn) {
  return agentSocketLocation(dataDir, CALL_AGENT_OWNER, token, { home, warn });
}

function removeFolder({ root, socketPath }) {
  removeBelow(root, path.dirname(socketPath));
}

// Once per data dir and process, before its first call agent: every marker is from an
// earlier process.
function sweep(dataDir, home) {
  const folder = markerFolder(dataDir);
  if (swept.has(folder)) return;
  swept.add(folder);
  let names = [];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return;
  }
  for (const name of names) {
    try {
      if (tokenPattern.test(name)) removeFolder(location(dataDir, name, home, () => {}));
      fs.rmSync(path.join(folder, name), { force: true, recursive: true });
    } catch {
      // A folder that cannot be removed now stays for the next start.
    }
  }
}

/**
 * Opens the call agent for one access: `access` is its agentHosts row (ssh type,
 * interactive allowed), `keyBackend` the vault key backend. Resolves
 * `{ socketPath, close() }`; close() closes the socket and removes its folder. Throws
 * `SSH_CALL_AGENT_BUSY` when MAX_CALL_AGENTS are open.
 */
export async function openCallAgent({
  dataDir,
  home = os.homedir(),
  access,
  keyBackend,
  lifetimeMs = CALL_AGENT_LIFETIME_MS,
  warn = (code) => console.warn(`SSH call agent socket: ${code}`),
  openssh = installedOpenSsh(),
}) {
  if (open >= MAX_CALL_AGENTS)
    throw codedError("SSH_CALL_AGENT_BUSY", "Too many SSH call agents");
  open += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    open -= 1;
  };
  let marker = null;
  let where = null;
  let socket = null;
  let timer = null;
  let closing = null;
  const close = async () => {
    clearTimeout(timer);
    try {
      await socket?.close();
      if (where) removeFolder(where);
      if (marker) fs.rmSync(marker, { force: true });
    } finally {
      release();
    }
  };
  const once = () => (closing ??= close());
  try {
    const bound = supportsSessionBind(await openssh);
    sweep(dataDir, home);
    const token = newAgentToken();
    where = location(dataDir, token, home, warn);
    marker = path.join(privateDirectory(markerFolder(dataDir)), token);
    fs.writeFileSync(marker, "", { mode: 0o600, flag: "wx" });
    socket = new SessionAgentSocket({
      socketPath: where.socketPath,
      root: where.root,
      authorize: async () => ({ hosts: [access] }),
      sign: (keyId, data, flags, options) =>
        keyBackend.sign({ id: keyId, publicKey: access.publicKey }, data, flags, options),
      onSigned: () => {},
      onDenied: () => {},
      unbound: !bound,
      maxAccepted: 1,
      // Its one connection ended: the slot and the socket go at once.
      onConnectionClosed: () => once().catch(() => {}),
      idleMs: lifetimeMs,
    });
    await socket.listen();
    timer = setTimeout(() => once().catch(() => {}), lifetimeMs);
    timer.unref?.();
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
  return { socketPath: where.socketPath, close: once };
}

/**
 * The call agent of `store` (SshAccessStore) for one SSH access projection. An access
 * whose key is missing is SSH_KEY_NOT_FOUND; any other failure (too many open, a row
 * the agent cannot serve, a socket that cannot listen) is logged with its code and is
 * the translated problem SSH_CALL_AGENT_BUSY or SSH_CALL_AGENT_FAILED (503).
 */
export async function accessCallAgent(store, access) {
  if (access.keyMissing) throw keyNotInVault();
  const [row] = agentHosts([access], [access.id], { interactiveHosts: true });
  try {
    if (!row) throw codedError("SSH_CALL_AGENT_FAILED", "Access not servable");
    return await openCallAgent({
      dataDir: store.dataDir,
      home: store.agentHome,
      access: row,
      keyBackend: store.keyBackend,
      warn: (code) => store.log.warn("SSH call agent socket:", code),
    });
  } catch (error) {
    const busy = error?.code === "SSH_CALL_AGENT_BUSY";
    store.log.warn("SSH call agent could not open:", error?.code || "error");
    throw sshProblem(
      busy ? "SSH_CALL_AGENT_BUSY" : "SSH_CALL_AGENT_FAILED",
      serverMessages.ssh.callAgentUnavailable,
      503,
    );
  }
}
