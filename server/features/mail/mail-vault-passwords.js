// Mail passwords in vault mode: the save path of MailAccountStore and the reconciliation
// of the vault's records with the catalog, modelled on the SFTP passwords
// (ssh/vault-password-removals.js).
//
// Anything that can leave a stray record or file queues the account id in the catalog
// part `passwordRemovals` (accounts.json): every save of a new password, before the
// vault is asked, and every removal. A drain decides from the catalog as it is when it
// runs: an account that still exists keeps its current revision, any other loses every
// record and file. An id leaves the queue once the vault confirmed its removal.
//
// Vault-mode saves, removals and drains run one at a time per store (`exclusive`), so
// no drain reads a revision that a save replaces before the removal runs. No log line
// or error carries a password.
import { randomUUID } from "node:crypto";
import fs from "node:fs";

const locks = new WeakMap();

/** Runs `operation` after every earlier exclusive operation of `store` settled. */
export function exclusive(store, operation) {
  const previous = locks.get(store) ?? Promise.resolve();
  const result = previous.then(() => operation());
  locks.set(
    store,
    result.catch(() => {}),
  );
  return result;
}

/** Queues `accountId` for reconciliation with a catalog write of its own; once at most. */
export function queueMailRemoval(store, accountId) {
  const queued = store.removals();
  if (queued.includes(accountId)) return;
  store.save(store.rows(), [...queued, accountId]);
}

// One round over the queue; the caller holds the store's turn (`exclusive`).
async function drain(store) {
  const { passwordBackend: backend, log } = store;
  let pending = 0;
  try {
    const queued = store.removals();
    pending = queued.length;
    if (!pending) return { done: 0, left: 0 };
    const done = new Set();
    let failure = null;
    for (const accountId of queued) {
      // A vault that does not answer ends the round; the rest stays queued.
      if (failure?.code === "MAIL_VAULT_UNREACHABLE") break;
      const row = store.rows().find((item) => item.id === accountId);
      try {
        const removed = row?.credentialRevision
          ? await backend.remove(accountId, { keepRevision: row.credentialRevision })
          : await backend.remove(accountId);
        if (removed) done.add(accountId);
      } catch (error) {
        failure = error;
      }
    }
    const left = store.removals().filter((accountId) => !done.has(accountId));
    if (done.size) store.save(store.rows(), left);
    if (failure)
      log.warn(
        `Mail accounts kept ${left.length} password removals in the key vault (${failure.code || "error"}).`,
      );
    return { done: done.size, left: left.length };
  } catch (error) {
    log.warn(
      `Mail accounts kept ${pending} password removals in the key vault (${error.code || "error"}).`,
    );
    return { done: 0, left: pending };
  }
}

/** Drains the removal queue in the store's turn; never rejects. */
export function drainMailRemovals(store) {
  return exclusive(store, () => drain(store));
}

/**
 * Saves the new `password` of `row` (a new account, or a changed one the catalog holds)
 * under a fresh revision, which it sets as `row.credentialRevision`, and commits the
 * row. The order is the crash safety: the id is queued before the vault is asked, the
 * password goes to the vault (or, where the vault cannot take it, to a file), then the
 * catalog commits, and the drain removes what is no longer current, also after a
 * failure. A vault that does not answer rejects with MAIL_VAULT_UNREACHABLE before
 * anything is written. The caller holds the store's turn (`exclusive`).
 */
export async function saveMailPassword(store, row, password) {
  const { passwordBackend: backend, passwords } = store;
  const { id } = row;
  try {
    queueMailRemoval(store, id);
    const revision = randomUUID();
    const stored = await backend.offer(row, revision, password);
    if (!stored) passwords.write(id, revision, password);
    const committed = { ...row, credentialRevision: revision };
    try {
      const rows = store.rows();
      store.save(
        rows.some((item) => item.id === id)
          ? rows.map((item) => (item.id === id ? committed : item))
          : [...rows, committed],
      );
    } catch (error) {
      // The committed password stays: drop only the new file and its marker.
      if (!stored) {
        fs.rmSync(passwords.file(id, revision), { force: true });
        passwords.settle(id);
      }
      throw error;
    }
    if (!stored) passwords.settle(id);
    row.credentialRevision = revision;
    return stored ? "vault" : "file";
  } finally {
    await drain(store);
    store.onStorageChange?.();
  }
}

/**
 * Removes an account in vault mode: the catalog commit drops the row and queues the id
 * in one write, then its cached text goes and the drain removes its records and files.
 * The caller holds the store's turn (`exclusive`).
 */
export async function removeMailAccount(store, id) {
  const queued = store.removals();
  store.save(
    store.rows().filter((item) => item.id !== id),
    queued.includes(id) ? queued : [...queued, id],
  );
  store.textCache.removeAccount(id);
  try {
    await drain(store);
  } finally {
    store.onStorageChange?.();
  }
}
