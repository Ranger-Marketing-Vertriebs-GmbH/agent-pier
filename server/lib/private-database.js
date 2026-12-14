import { serverMessages } from "./i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { problem } from "./storage.js";

/** Reject filesystem aliases before opening application-owned SQLite storage. */
export function privateDatabase(directory, name) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const root = fs.lstatSync(directory);
  if (
    !root.isDirectory() ||
    root.isSymbolicLink() ||
    (process.getuid && root.uid !== process.getuid())
  )
    throw problem(serverMessages.operations.unsafeDatabaseDirectory, 409);
  fs.chmodSync(directory, 0o700);
  const file = path.join(directory, name);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      const info = fs.lstatSync(file + suffix);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.nlink !== 1 ||
        (process.getuid && info.uid !== process.getuid())
      )
        throw problem(serverMessages.operations.unsafeDatabaseFile, 409);
      fs.chmodSync(file + suffix, 0o600);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  if (!fs.existsSync(file))
    fs.closeSync(
      fs.openSync(
        file,
        fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          fs.constants.O_WRONLY |
          fs.constants.O_NOFOLLOW,
        0o600,
      ),
    );
  const db = new DatabaseSync(file);
  try {
    // SQLite's default page cache holds 2 MB. A table larger than that is read from
    // disk again on every scan, so a periodic job re-read a whole database each second.
    // The cache grows only as far as a database's pages need it.
    db.exec(
      "PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA cache_size=-32768;",
    );
    for (const suffix of ["-wal", "-shm"])
      if (fs.existsSync(file + suffix)) fs.chmodSync(file + suffix, 0o600);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
