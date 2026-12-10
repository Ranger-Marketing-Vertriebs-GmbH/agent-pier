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

const stopsRun = (error) =>
  error?.code === "MAIL_VAULT_UNREACHABLE" || error?.code === "SSH_VAULT_ACCESS_DENIED";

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
      // A vault that does not answer or refuses the access key ends the round; the
      // rest stays queued.
      if (stopsRun(failure)) break;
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

const deniedAtStart =
  "Mail password files stay on disk until the next start: the key vault refused this installation's access key.";
const unreachableAtStart =
  "Mail password files stay on disk until the next start: the key vault is not reachable.";

// Accounts whose current revision is a file the vault could take.
const fileRows = (store) =>
  store
    .rows()
    .filter(
      (row) =>
        row.credentialRevision &&
        store.passwordBackend.location(row.id, row.credentialRevision) === "file" &&
        store.passwordBackend.fileReason(row) === null,
    );

// Moves one account: true once the catalog names the fresh revision the vault proved.
// A vault that does not answer or refuses the access key rejects, which ends the run;
// the queued id lets the drain remove a stray record.
async function moveOne(store, row) {
  const { id, credentialRevision: revision } = row;
  let password;
  try {
    password = store.passwords.read(id, revision);
  } catch {
    return false;
  }
  queueMailRemoval(store, id);
  const next = randomUUID();
  try {
    if (!(await store.passwordBackend.offer(row, next, password))) return false;
    store.save(
      store
        .rows()
        .map((item) => (item.id === id ? { ...item, credentialRevision: next } : item)),
    );
    return true;
  } catch (error) {
    if (stopsRun(error)) throw error;
    return false;
  }
}

async function move(store) {
  const { passwordBackend: backend, log } = store;
  const moved = [];
  const kept = [];
  if (backend?.mode !== "vault") return { moved, kept, skipped: true };
  let answered = false;
  try {
    // Nothing to move asks nothing of the vault.
    if (!fileRows(store).length) return { moved, kept, skipped: false };
    await backend.probe();
    answered = true;
    // After the probe: a vault that needs an update takes nothing.
    for (const row of fileRows(store))
      ((await moveOne(store, row)) ? moved : kept).push(row.id);
  } catch (error) {
    log.warn(
      error?.code === "MAIL_VAULT_UNREACHABLE"
        ? unreachableAtStart
        : error?.code === "SSH_VAULT_ACCESS_DENIED"
          ? deniedAtStart
          : `Mail password files stay on disk until the next start (${error?.code || "error"}).`,
    );
  }
  if (kept.length)
    log.warn(
      `${kept.length} mail password files could not be moved into the key vault and stay on disk.`,
    );
  if (moved.length) {
    try {
      store.onStorageChange?.();
    } catch {}
  }
  return { moved, kept, skipped: !answered };
}

/**
 * Moves the password files of `store` into the vault at a start in vault mode, in the
 * store's turn. Per account whose current revision is a file the vault can take: read
 * the file (unreadable: kept), queue the id, offer the password under a fresh revision,
 * and commit that revision once the vault proved it. The file goes only with the drain
 * that follows (MailAccountStore#ready), so the catalog always names a password that
 * exists. Resolves with the ids moved and kept; `skipped` when the backend is not the
 * vault's or the vault did not answer. Never rejects; logs counts only.
 */
export function moveMailPasswords(store) {
  return exclusive(store, () => move(store));
}

/** Removes the password folders that the drain left empty; in the store's turn. */
export function removeEmptyMailFolders(store) {
  return exclusive(store, () => {
    let rows = [];
    try {
      rows = store.rows();
    } catch {}
    for (const row of rows) {
      try {
        const folder = store.passwords.hostDirectory(row.id);
        if (fs.existsSync(folder) && !fs.readdirSync(folder).length) fs.rmdirSync(folder);
      } catch {}
    }
  });
}
