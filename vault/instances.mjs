// The enrolled instances the daemon serves: each entry of the enrollment file checked,
// with the paths of its relay, forwarder and mail relay sockets and the digest of its
// installation's access key (null when the entry has none or an invalid one). Loaded
// only after the daemon's code check, like everything else outside node's builtins.
import path from "node:path";
import { validAccessDigest } from "../server/features/ssh/vault-access-wire.js";
import { mailSocketFor } from "../server/features/ssh/vault-mail-wire.js";
import { relaySocketFor } from "../server/features/ssh/vault-relay-wire.js";
import { forwarderSocketFor } from "../server/features/ssh/vault-token-wire.js";

// An extra socket of the instance (relay, forwarder, mail relay): null with one log line
// when its path is too long or already taken.
export function extraSocket(socket, seen, instanceId, what, log) {
  if (!socket) {
    log(`instance ${instanceId}: no ${what}, the socket path is too long`);
    return null;
  }
  if (seen.has(socket)) {
    log(`instance ${instanceId}: no ${what}, its socket path is taken`);
    return null;
  }
  seen.add(socket);
  return socket;
}

/** The valid entries of the enrollment, in order; every skipped one is logged. */
export function validInstances(entries, runDir, log) {
  const seen = new Set();
  const instances = [];
  entries.forEach((entry, index) => {
    const socket = typeof entry?.socket === "string" ? path.resolve(entry.socket) : "";
    const problem = !(Number.isInteger(entry?.uid) && entry.uid >= 0)
      ? "uid"
      : typeof entry.instanceId !== "string" ||
          !/^[A-Za-z0-9._-]+$/.test(entry.instanceId)
        ? "instanceId"
        : entry.instanceId.startsWith(".")
          ? "instanceId"
          : !socket || path.dirname(socket) !== runDir
            ? "socket outside the run directory"
            : seen.has(socket)
              ? "duplicate socket"
              : null;
    if (problem) {
      log(`skipping instance ${index}: invalid ${problem}`);
      return;
    }
    seen.add(socket);
    const { uid, instanceId } = entry;
    const extra = (socketFor, what) =>
      extraSocket(socketFor(socket), seen, instanceId, what, log);
    const relaySocket = extra(relaySocketFor, "relay");
    const httpSocket = extra(forwarderSocketFor, "forwarder");
    const mailSocket = extra(mailSocketFor, "mail relay");
    const accessDigest = validAccessDigest(entry.accessDigest)
      ? entry.accessDigest
      : null;
    instances.push({
      uid,
      instanceId,
      socket,
      relaySocket,
      httpSocket,
      mailSocket,
      accessDigest,
    });
  });
  return instances;
}
