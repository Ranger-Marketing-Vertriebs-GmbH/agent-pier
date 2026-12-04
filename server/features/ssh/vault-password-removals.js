// Reconciling SFTP passwords in the vault with the catalog. Anything that can leave a
// stray record or file queues the access id in the catalog part `passwordRemovals`: a
// committed password or binding change, a delete, a switch away from password auth, and
// a rollback whose own removal failed. The drain decides from the catalog as it is when
// it runs, never from what was true at queueing, so an access a restore brought back or
// a revision an older release wrote is kept.
//
// Entry: { accessId }; an access is queued at most once.

const part = "passwordRemovals";

/** Queues `accessId` inside the current catalog transaction; queued once at most. */
export function queuePasswordRemoval(catalog, accessId) {
  const entries = catalog.read()[part];
  if (entries.some((entry) => entry.accessId === accessId)) return;
  catalog.replacePart(part, [...entries, { accessId }]);
}

// What the catalog keeps of an access: its current password revision, nothing, or
// null when there is nothing to decide (a password row without a revision).
function removalFor(current, accessId) {
  const row = current.sftpHosts.find((item) => item.id === accessId);
  if (!row || row.type !== "sftp" || row.auth !== "password") return {};
  return row.credentialRevision ? { keepRevision: row.credentialRevision } : null;
}

/**
 * Drains the queue; called outside any catalog transaction. The vault calls run in a
 * transaction of their own, so no save can put a new revision between the read of the
 * catalog and the removal. Per access: keep the revision the catalog names now (password
 * auth), else remove all. An entry leaves the queue only once a vault with a relay
 * confirmed it: without a relay the backend removes files only. A vault that does not
 * answer ends the round. A current revision that is neither a file nor in the vault
 * removes nothing: the entry stays, `onMissing(accessId, revision)` hears it and one
 * line is logged. Never rejects.
 */
export async function drainPasswordRemovals({
  catalog,
  backend,
  log = console,
  onMissing,
}) {
  let pending = 0;
  try {
    pending = catalog.read()[part].length;
    if (!pending) return { done: 0, left: 0 };
    return await catalog.run(async () => {
      const current = catalog.read();
      const entries = current[part];
      const left = [];
      let failure = null;
      let missing = 0;
      for (const entry of entries) {
        if (failure?.code === "SSH_VAULT_UNREACHABLE") {
          left.push(entry);
          continue;
        }
        const removal = removalFor(current, entry.accessId);
        if (!removal) continue;
        try {
          // Never remove the other revisions when the current one is lost: one of
          // them may be the only copy of the password left.
          if (
            removal.keepRevision &&
            !(await backend.has(entry.accessId, removal.keepRevision))
          ) {
            left.push(entry);
            missing += 1;
            try {
              onMissing?.(entry.accessId, removal.keepRevision);
            } catch {}
            continue;
          }
          await backend.remove(entry.accessId, removal);
          // remove() probed the vault just now, so `relay` is current.
          if (backend.mode === "vault" && !backend.relay) left.push(entry);
        } catch (error) {
          left.push(entry);
          failure = error;
        }
      }
      if (left.length !== entries.length) catalog.replacePart(part, left);
      if (missing)
        log.warn(
          `SSH catalog kept ${missing} SFTP password removals: the current password is neither a file nor in the key vault.`,
        );
      if (failure)
        log.warn(
          `SSH catalog kept ${left.length} SFTP password removals (${failure.code || "error"}).`,
        );
      return { done: entries.length - left.length, left: left.length };
    });
  } catch (error) {
    log.warn(
      `SSH catalog kept ${pending} SFTP password removals (${error.code || "error"}).`,
    );
    return { done: 0, left: pending };
  }
}
