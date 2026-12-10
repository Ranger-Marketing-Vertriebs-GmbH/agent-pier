// The move of an installation's SFTP password files into the vault, once it is enrolled
// and the vault serves a relay: run at every server start in vault mode, so an
// interrupted move finishes on the next.
//
// Per access whose current revision R is a file: queue the access for reconciliation
// (its own commit), then in one catalog transaction read the file, put the password
// under a fresh revision R' with the access's current binding, prove through
// `password-list` that the vault holds R' with that binding, and make R' the access's
// revision. Only the reconciliation after that commit (vault-password-removals.js)
// removes the R file and every other record or file of the access. A fresh revision
// means a record of R that a crashed earlier run left with another binding can never
// block the move, and the file is never deleted before the catalog names a revision the
// vault confirmed. A crash at any point leaves the password in the file the catalog
// names, or in the vault record it names; the queued access tells the next start's
// reconciliation what to clean up.
//
// Never throws; no log line or error carries a password.
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { passwordBinding } from "./sftp-host-access.js";
import {
  drainPasswordRemovals,
  queuePasswordRemoval,
} from "./vault-password-removals.js";

const unreachable = (error) => error?.code === "SSH_VAULT_UNREACHABLE";
const denied = (error) => error?.code === "SSH_VAULT_ACCESS_DENIED";
// Failures that say nothing about one access: the whole run stops (vault-move.js).
const stopsRun = (error) =>
  unreachable(error) || denied(error) || error?.code === "SSH_VAULT_NO_RELAY";

const bindingFields = ["host", "port", "username", "hostKey"];

// Password accesses whose current revision is still a file.
const fileRows = (store, backend) =>
  (store.catalog.read().sftpHosts || []).filter(
    (row) =>
      row?.type === "sftp" &&
      row.auth === "password" &&
      row.credentialRevision &&
      backend.location(row.id, row.credentialRevision) === "file",
  );

// The access as the catalog holds it now, when it still names the file `revision`.
function current(store, backend, id, revision) {
  const row = store.catalog.read().sftpHosts?.find((item) => item.id === id);
  if (!row || row.auth !== "password" || row.credentialRevision !== revision) return null;
  return backend.location(id, revision) === "file" ? row : null;
}

class NotProven extends Error {}

/**
 * Moves one access in a transaction of its own; resolves with "moved", "kept" or
 * "gone" (the catalog changed meanwhile). A vault that does not answer, that refuses
 * the access key or that lost its relay rejects, which ends the run.
 */
async function moveOne(store, backend, row, queued) {
  const { id, credentialRevision: revision } = row;
  try {
    store.passwords.read(id, revision);
  } catch {
    return "kept";
  }
  // Committed before the put: a crash after it leaves a queued access, whose
  // reconciliation removes the stray record.
  await store.catalog.run(() => queuePasswordRemoval(store.catalog, id));
  queued.add(id);
  try {
    return await store.catalog.run(async () => {
      const access = current(store, backend, id, revision);
      if (!access) return "gone";
      const password = store.passwords.read(id, revision);
      const next = randomUUID();
      const binding = passwordBinding(access, next);
      const location = await backend.put(binding, password);
      if (location !== "vault") {
        // The relay went away: drop the file the put wrote for an uncommitted revision.
        fs.rmSync(store.passwords.file(id, next), { force: true });
        store.passwords.settle(id);
        throw Object.assign(new Error("no relay"), { code: "SSH_VAULT_NO_RELAY" });
      }
      const listed = (await backend.list(id)).find((record) => record.revision === next);
      if (!listed || bindingFields.some((field) => listed[field] !== binding[field]))
        throw new NotProven();
      store.catalog.replacePart(
        "sftpHosts",
        store.catalog
          .read()
          .sftpHosts.map((item) =>
            item.id === id ? { ...item, credentialRevision: next } : item,
          ),
      );
      return "moved";
    });
  } catch (error) {
    if (stopsRun(error)) throw error;
    return "kept";
  }
}

// Removes the password folders of the catalog's accesses that the reconciliation left
// empty (this run's or a crashed earlier run's); it runs at start, before the server
// listens, so no save writes a password file meanwhile.
function removeEmptyFolders(store) {
  for (const row of store.catalog.read().sftpHosts || []) {
    try {
      const folder = store.passwords.hostDirectory(row.id);
      if (fs.existsSync(folder) && !fs.readdirSync(folder).length) fs.rmdirSync(folder);
    } catch {}
  }
}

/**
 * Moves every SFTP password file of `store` into the vault `backend`. Reconciles the
 * queued accesses before (so stray records of earlier failed saves never fill an
 * access's revisions) and after (removing the moved files). Resolves with the ids moved
 * by this run, the ids kept in files that need the owner (an unreadable file, a put the
 * vault refused or did not prove), and `skipped`: true when nothing was tried because
 * the vault did not answer or serves no relay (file mode, protocol 1, a relay socket
 * path that is too long). `onChange` is called once when any row changed;
 * `onMissing` hears accesses whose current password is nowhere (drainPasswordRemovals).
 */
export async function movePasswordsToVault({
  store,
  backend = store?.passwordBackend,
  log = console,
  onChange,
  onMissing,
}) {
  const moved = [];
  const kept = [];
  const queued = new Set();
  if (backend?.mode !== "vault" || !store?.catalog) return { moved, kept, skipped: true };
  try {
    await backend.probe();
  } catch {}
  if (!backend.relay) {
    // A vault that did not answer is named by the status; one without a relay as well
    // (protocol 1 needs an update) or, with a too long relay socket path, by its log.
    return { moved, kept, skipped: true };
  }
  const drain = () =>
    drainPasswordRemovals({ catalog: store.catalog, backend, log, onMissing });
  let refused = false;
  try {
    // A drain that met a refused access key has logged it; nothing else is asked.
    if ((await drain()).denied) return { moved, kept, skipped: false };
    for (const row of fileRows(store, backend)) {
      const outcome = await moveOne(store, backend, row, queued);
      if (outcome === "moved") moved.push(row.id);
      if (outcome === "kept") kept.push(row.id);
    }
  } catch (error) {
    refused = denied(error);
    log.warn(
      unreachable(error)
        ? "SFTP password files stay on disk until the next start: the key vault is not reachable."
        : refused
          ? "SFTP password files stay on disk until the next start: the key vault refused this installation's access key."
          : `SFTP password files stay on disk until the next start (${error?.code || "error"}).`,
    );
  }
  if (queued.size && !refused) {
    // Never rejects: what it cannot finish stays queued for the next start.
    await drain();
  }
  removeEmptyFolders(store);
  if (kept.length)
    log.warn(
      `${kept.length} SFTP password files could not be moved into the key vault and stay on disk.`,
    );
  if (moved.length || kept.length) {
    try {
      onChange?.();
    } catch {}
  }
  return { moved, kept, skipped: false };
}
