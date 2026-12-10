// Reconciling SFTP passwords in the vault with the catalog. Anything that can leave a
// stray record or file queues the access id in the catalog part `passwordRemovals`: a
// committed password or binding change, a delete, a switch away from password auth, and
// a rollback whose own removal failed. The drain decides from the catalog as it is when
// it runs, never from what was true at queueing, so an access a restore brought back or
// a revision an older release wrote is kept.
//
// Entry: { accessId, restoredRevision? }; an access is queued at most once. A restore of
// a vault-mode backup (sftp-backup.js) queues a host it brought back without a password
// file with `restoredRevision`: when its row still names that revision and neither a
// file nor the vault holds it, the drain leaves the row without a revision, so the
// access asks for its password (`hasPassword` false) instead of needing attention.

const part = "passwordRemovals";
// A vault that does not answer or refuses the access key ends the round.
const stopsDrain = (error) =>
  error?.code === "SSH_VAULT_UNREACHABLE" || error?.code === "SSH_VAULT_ACCESS_DENIED";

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
 * answer or refuses the access key ends the round (`denied: true` for the latter). A current revision that is neither a file nor in the vault
 * removes nothing: the entry stays, `onMissing(accessId, revision)` hears it and one
 * line is logged, unless it is the `restoredRevision` and the answer is certain (files,
 * or a vault with a relay); a vault without a relay cannot show its records, so such an
 * entry just stays. `restoredOnly` (file mode) drains only restored entries.
 * Never rejects.
 */
export async function drainPasswordRemovals({
  catalog,
  backend,
  log = console,
  onMissing,
  restoredOnly = false,
}) {
  let pending = 0;
  try {
    const queued = catalog.read()[part];
    pending = queued.length;
    if (!pending) return { done: 0, left: 0 };
    // Nothing to decide: no transaction, so the catalog file stays untouched.
    if (restoredOnly && !queued.some((entry) => entry.restoredRevision))
      return { done: 0, left: pending };
    return await catalog.run(async () => {
      const current = catalog.read();
      const entries = current[part];
      const left = [];
      let failure = null;
      let missing = 0;
      const forgotten = new Set();
      for (const entry of entries) {
        if (stopsDrain(failure) || (restoredOnly && !entry.restoredRevision)) {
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
            // has() probed the vault just now, so `relay` is current.
            if (
              entry.restoredRevision === removal.keepRevision &&
              (backend.mode !== "vault" || backend.relay)
            ) {
              forgotten.add(entry.accessId);
              continue;
            }
            left.push(entry);
            // Without a relay the vault's records cannot be seen: the password may
            // well be there, so nothing is reported.
            if (backend.mode === "vault" && !backend.relay) continue;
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
      if (forgotten.size)
        catalog.replacePart(
          "sftpHosts",
          catalog
            .read()
            .sftpHosts.map((row) =>
              forgotten.has(row.id) ? { ...row, credentialRevision: null } : row,
            ),
        );
      if (left.length !== entries.length) catalog.replacePart(part, left);
      if (missing)
        log.warn(
          `SSH catalog kept ${missing} SFTP password removals: the current password is neither a file nor in the key vault.`,
        );
      if (failure)
        log.warn(
          `SSH catalog kept ${left.length} SFTP password removals (${failure.code || "error"}).`,
        );
      return {
        done: entries.length - left.length,
        left: left.length,
        ...(failure?.code === "SSH_VAULT_ACCESS_DENIED" ? { denied: true } : {}),
      };
    });
  } catch (error) {
    log.warn(
      `SSH catalog kept ${pending} SFTP password removals (${error.code || "error"}).`,
    );
    return { done: 0, left: pending };
  }
}
