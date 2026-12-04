// Removal tombstones for SFTP passwords in the vault. A delete or a password change in
// vault mode queues the removal in the catalog part `passwordRemovals` in its own
// transaction; after the commit (and at every start) the queue is drained. An entry
// leaves the queue only once the vault confirmed the removal, so a vault that is down
// during a delete never keeps a usable record of an access the catalog forgot.
//
// Entry: { accessId, keepRevision } — remove every record of the access except
// `keepRevision`; `keepRevision: null` removes them all.

const part = "passwordRemovals";

/**
 * Queues the removal inside the current catalog transaction. A newer entry for the same
 * access replaces the older one: it names the revision the catalog now keeps, and an
 * older `keepRevision` would remove it.
 */
export function queuePasswordRemoval(catalog, { accessId, keepRevision }) {
  const entries = catalog.read()[part].filter((entry) => entry.accessId !== accessId);
  catalog.replacePart(part, [
    ...entries,
    { accessId, keepRevision: keepRevision ?? null },
  ]);
}

const optionsOf = ({ keepRevision }) => (keepRevision ? { keepRevision } : {});

/**
 * Drains the queue; called outside any catalog transaction. The vault calls run in a
 * transaction of their own, so no save can put a new revision between the read of the
 * queue and the removal. Only the entries the vault confirmed leave the queue: without
 * a relay the backend removes files only, and the entry stays until a vault with a relay
 * confirms it. A vault that does not answer ends the round. Never rejects.
 */
export async function drainPasswordRemovals({ catalog, backend, log = console }) {
  let pending = 0;
  try {
    pending = catalog.read()[part].length;
    if (!pending) return { done: 0, left: 0 };
    return await catalog.run(async () => {
      const entries = catalog.read()[part];
      const left = [];
      let failure = null;
      for (const entry of entries) {
        if (failure?.code === "SSH_VAULT_UNREACHABLE") {
          left.push(entry);
          continue;
        }
        try {
          await backend.remove(entry.accessId, optionsOf(entry));
          // remove() probed the vault just now, so `relay` is current.
          if (backend.mode === "vault" && !backend.relay) left.push(entry);
        } catch (error) {
          left.push(entry);
          failure = error;
        }
      }
      if (left.length !== entries.length) catalog.replacePart(part, left);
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
