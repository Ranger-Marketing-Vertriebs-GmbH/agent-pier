// The server's door to the key vault's SFTP relay. A session's ProxyCommand
// (vault-relay-proxy.js) connects here instead of to the vault: it writes one line,
// `<sessionId>.<token> <accessId>\n` (ssh-relay-door-wire.js), and then speaks SSH. The
// door checks the SSH tools' capability, that the access is assigned to the session and
// is a password SFTP access whose current password the vault holds, then connects to
// the vault's relay, writes the relay's first line itself — the relay login it derives
// from the server's own row, never from the client, and the vault's access key
// (vault-access-wire.js) — and joins both sides: ssh signs in with the relay login the
// session config names, which a relay of vault protocol 10 accepts only when it is the
// line's login, and the pinned host key stays the relay's. Against an older vault no line
// is written and the relay takes the login from ssh's sign-in. A vault connection closed
// before the relay answered has the access probed again for the next one; it is not
// retried. Every `authorizeEveryMs` the door checks each joined connection
// again and closes it when the session stopped, the assignment went or the password
// changed. A refusal closes the connection without writing a byte; the token is never
// logged or audited.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { authorizeSsh, readCapabilityRecord } from "./ssh-capability.js";
import { sshRelayDoorSocket } from "./ssh-management-client.js";
import {
  DOOR_FIRST_LINE_MS,
  DOOR_LINE_MAX,
  DOOR_PER_SESSION,
  parseDoorLine,
} from "./ssh-relay-door-wire.js";
import { accessForSocket, accessReady } from "./vault-access.js";
import { relayAccessLine } from "./vault-access-wire.js";
import { relayLogin } from "./vault-relay-wire.js";
import { isCodingCli } from "../clis/catalog.js";
import { privateFolder } from "../memory/memory-validation.js";
import { clearStaleSocket } from "../../lib/stale-socket.js";

export const AUTHORIZE_EVERY_MS = 2000;

/**
 * What the session may reach through the door: `{ session, login }`, `{ denied }` for a
 * valid capability whose access is not assigned, or null.
 */
async function admit(management, { sessionId, token, accessId }) {
  const { dataDir, store, grants } = management;
  let session;
  try {
    session = authorizeSsh(dataDir, {
      sessionId,
      token,
      generation: readCapabilityRecord(dataDir, sessionId)?.generation,
    });
  } catch {
    return null;
  }
  if (!isCodingCli(session.tool)) return null;
  try {
    if (!(await grants.effective(session)).includes(accessId)) return { denied: true };
    const row = store.raw().find((item) => item?.id === accessId);
    const backend = store.passwordBackend;
    if (
      row?.type !== "sftp" ||
      row.auth !== "password" ||
      backend?.mode !== "vault" ||
      backend.location(accessId, row.credentialRevision) !== "vault"
    )
      return null;
    return { session, login: relayLogin(accessId, row.credentialRevision) };
  } catch {
    return null;
  }
}

/**
 * Opens the vault's relay at `socket` for `login`: the first line with the access key
 * when the vault requires it, nothing otherwise.
 */
export async function connectRelay(socket, login) {
  const access = accessForSocket(socket);
  await accessReady(access);
  const key = access?.key() ?? null;
  // Built first: a line that cannot be built leaves no vault connection open.
  const line = key ? relayAccessLine(login, key) : null;
  const vault = net.connect(socket);
  if (line) vault.write(line);
  vault.once("close", () => {
    if (!vault.bytesRead) access?.refresh().catch(() => {});
  });
  return vault;
}

/**
 * Starts the door of `management` (SshManagement) at `sshRelayDoorSocket`, in the
 * broker's private folder once the broker listens. `connectVault({ login })` opens the
 * vault side (by default connectRelay on the password backend's relay socket); it may
 * answer a promise.
 */
export function createRelayDoor(
  management,
  {
    connectVault = ({ login }) =>
      connectRelay(management.store.passwordBackend.relay.socket, login),
    firstLineMs = DOOR_FIRST_LINE_MS,
    authorizeEveryMs = AUTHORIZE_EVERY_MS,
  } = {},
) {
  const socketPath = sshRelayDoorSocket(management.dataDir);
  const sockets = new Set();
  const live = new Set();
  // Admitted connections whose vault side is still opening, per session.
  const opening = new Map();
  let server = null;
  let timer = null;
  let checking = false;
  let closed = false;

  const connections = (sessionId) =>
    [...live].filter((entry) => entry.sessionId === sessionId).length +
    (opening.get(sessionId) ?? 0);
  const countOpening = (sessionId, delta) => {
    const count = (opening.get(sessionId) ?? 0) + delta;
    if (count > 0) opening.set(sessionId, count);
    else opening.delete(sessionId);
  };

  const drop = (entry) => {
    live.delete(entry);
    entry.client.destroy();
    entry.vault.destroy();
  };

  async function recheck() {
    if (checking) return;
    checking = true;
    try {
      await Promise.all(
        [...live].map(async (entry) => {
          const admitted = await admit(management, entry);
          if (admitted?.login !== entry.login) drop(entry);
        }),
      );
    } finally {
      checking = false;
    }
  }

  async function join(client, line, rest) {
    const parsed = parseDoorLine(line);
    if (!parsed) return client.destroy();
    const admitted = await admit(management, parsed);
    if (admitted?.denied)
      management.audit?.append({
        action: "sftp.denied",
        resourceType: "ssh",
        resourceId: parsed.accessId,
        sessionId: parsed.sessionId,
        source: "relay-door",
        outcome: "failure",
      });
    if (
      closed ||
      client.destroyed ||
      !admitted?.login ||
      connections(parsed.sessionId) >= DOOR_PER_SESSION
    )
      return client.destroy();
    // The slot is taken at admit, before the vault side opens (DOOR_PER_SESSION).
    countOpening(parsed.sessionId, 1);
    let vault;
    try {
      vault = await connectVault({ login: admitted.login });
    } catch {
      return client.destroy();
    } finally {
      countOpening(parsed.sessionId, -1);
    }
    if (closed || client.destroyed) {
      vault.destroy();
      return client.destroy();
    }
    const entry = {
      sessionId: parsed.sessionId,
      token: parsed.token,
      accessId: parsed.accessId,
      login: admitted.login,
      client,
      vault,
    };
    live.add(entry);
    vault.on("error", () => drop(entry));
    client.on("error", () => drop(entry));
    // A clean end of one side ends the other after what it still has to send.
    const ended = (other) => (hadError) => {
      if (hadError) return drop(entry);
      other.end();
      if (client.destroyed && vault.destroyed) live.delete(entry);
    };
    client.once("close", ended(vault));
    vault.once("close", ended(client));
    if (rest.length) vault.write(rest);
    client.pipe(vault);
    vault.pipe(client);
  }

  function accept(client) {
    sockets.add(client);
    client.on("error", () => client.destroy());
    let buffered = Buffer.alloc(0);
    const deadline = setTimeout(() => client.destroy(), firstLineMs);
    client.once("close", () => {
      clearTimeout(deadline);
      sockets.delete(client);
    });
    const read = (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.subarray(0, DOOR_LINE_MAX).indexOf(0x0a);
      if (end === -1) {
        if (buffered.length >= DOOR_LINE_MAX) client.destroy();
        return;
      }
      client.off("data", read);
      client.pause();
      clearTimeout(deadline);
      join(
        client,
        buffered.subarray(0, end).toString("latin1"),
        buffered.subarray(end + 1),
      ).catch(() => client.destroy());
    };
    client.on("data", read);
  }

  async function start() {
    privateFolder(path.dirname(socketPath));
    await clearStaleSocket(socketPath, {
      unsafe: () => Error("Unsafe relay door socket."),
      live: () => Error("Relay door already running."),
      changed: () => Error("Relay door socket changed."),
    });
    if (closed) return;
    // Each side's end reaches the other (pipe); a side closes once both ended.
    server = net.createServer({ allowHalfOpen: true }, accept);
    server.maxConnections = 64;
    server.on("error", () => {});
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch (error) {
      await new Promise((resolve) => server.close(resolve));
      throw error;
    }
    timer = setInterval(() => recheck().catch(() => {}), authorizeEveryMs);
    timer.unref();
  }

  const ready = management.broker.ready.then(start);

  async function close() {
    if (closed) return;
    closed = true;
    await ready.catch(() => {});
    clearInterval(timer);
    for (const entry of [...live]) drop(entry);
    for (const socket of sockets) socket.destroy();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
  }

  return { socketPath, ready, close, connections };
}
