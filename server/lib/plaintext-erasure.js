// Removing a plaintext secret from a SQLite database so that no copy stays readable in
// the database file, its free pages or its WAL. Used by the stores whose tokens move to
// the key vault (channel-store.js, voice-connections.js).

/** Runs `operation` with secure_delete on, restoring the connection's previous setting. */
export function withSecureDelete(db, operation) {
  const previous = db.prepare("PRAGMA secure_delete").get().secure_delete;
  db.exec("PRAGMA secure_delete=ON");
  try {
    return operation();
  } finally {
    db.exec(`PRAGMA secure_delete=${previous ? "ON" : "OFF"}`);
  }
}

/**
 * Moves the WAL into the database file, rewrites every page and empties the WAL again:
 * afterwards neither holds what committed deletes removed. Outside any transaction.
 */
export function settleDatabase(db) {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE);");
}

/**
 * Runs `write(erased)`, which runs its own transaction, with secure_delete on; `write`
 * calls `erased()` when it removed a non-empty plaintext secret. After such a write
 * the database is settled, so a token entered at runtime leaves no copy behind. The
 * write has committed by then: a settle that fails (a reader of another connection
 * holds the WAL) is left to the next one and does not undo it.
 */
export function erasePlaintext(db, write) {
  let erased = false;
  const result = withSecureDelete(db, () => write(() => (erased = true)));
  if (erased) {
    try {
      settleDatabase(db);
    } catch {
      // The rows are overwritten already; the next settle takes the rest.
    }
  }
  return result;
}
