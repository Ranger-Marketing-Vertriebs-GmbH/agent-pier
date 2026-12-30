// OpenCode 2 migrates an OpenCode 1 database in place, on its first use by any command,
// and there is no way back. Before an OpenCode 2 process touches such data, the whole
// data folder is copied beside it as `<folder>.opencode1-<date>`; the owner can delete
// a copy. The copies hold logins (`auth.json`, the database): owner-only modes, and
// their content reaches no log and no browser answer.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { backup, DatabaseSync } from "node:sqlite";
import { serverMessages } from "../../../lib/i18n/de.js";
import { removeTree } from "../../../lib/remove-tree.js";
import { problem } from "../../../lib/storage.js";
import { inFolder, openInside } from "../../assistants/project-open.js";
import { hasColumns, isTable } from "../../chat/readonly-sqlite.js";
import { safePath } from "../../plugins/plugin-schema.js";
import { dataRoot } from "./profile.js";

const DATABASE = "opencode.db";
// The database is copied through SQLite, which folds its WAL in.
const DATABASE_FILES = new Set(
  ["", "-wal", "-shm", "-journal"].map((suffix) => `${DATABASE}${suffix}`),
);
// What makes a finished copy one; written before the copy gets its name.
const MANIFEST = ".agentpier-copy.json";
// node:sqlite waits for a busy database on the main thread: it is never let to
// (`timeout: 0`), and the retries wait between the attempts instead.
const RETRY_MS = 100;
const TRIES = 5;
// How long a background read waits for a copy under way.
const BACKGROUND_WAIT_MS = 6000;
const LOCK = "PRAGMA locking_mode=EXCLUSIVE; BEGIN IMMEDIATE; COMMIT";

const listeners = new Set();
/** `listener()` runs after a copy was made or deleted; returns how to stop. */
export function onCopiesChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const changed = () => {
  for (const listener of listeners) listener();
};

export const isBusy = (error) => /database is (?:locked|busy)/i.test(error.message);

async function whenFree(run) {
  for (let attempt = 1; ; attempt++) {
    try {
      return run();
    } catch (error) {
      if (!isBusy(error) || attempt >= TRIES) throw error;
      await delay(RETRY_MS);
    }
  }
}

const refused = (message, detail) =>
  Object.assign(problem(message, 409), {
    code: "OPENCODE_DATA_COPY_FAILED",
    ...detail,
  });

// SQLite's codes: full, corrupt, not a database.
const SQLITE = { 13: "NoSpace", 11: "Damaged", 26: "Damaged" };
const SYSTEM = {
  ENOSPC: "NoSpace",
  EDQUOT: "NoSpace",
  EACCES: "NoAccess",
  EPERM: "NoAccess",
  EROFS: "NoAccess",
};

/**
 * The refusal of an OpenCode 2 start, or of listing or deleting the copies; `inUse`:
 * another process holds the database.
 * An error's own message would name private paths: it goes to the server log only.
 */
function refusal(error) {
  if (error.code === "OPENCODE_DATA_COPY_FAILED") return error;
  if (isBusy(error))
    return refused(serverMessages.accounts.openCodeDataInUse, { inUse: true });
  console.error(`OpenCode data copy failed: ${error.code || ""} ${error.message}`);
  const known = SYSTEM[error.code] ?? SQLITE[error.errcode & 0xff] ?? "Failed";
  return refused(serverMessages.accounts[`openCodeDataCopy${known}`]);
}

const statOf = (file) => fs.statSync(file, { throwIfNoEntry: false });

/** The data folder of a launch's environment: the guard's and the listing's one. */
export const dataDirectory = (env, home) => path.resolve(dataRoot(env, home));

const hasSchemaV2 = (db) =>
  Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2'")
      .get(),
  );

/** `read(db)` on the database of `dataDir`, opened read-only without waiting. */
function reading(dataDir, read) {
  const db = new DatabaseSync(path.join(dataDir, DATABASE), {
    readOnly: true,
    timeout: 0,
  });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** Whether `dataDir` holds a database OpenCode 2 has not migrated (no `session_v2`). */
export function needsCopy(dataDir) {
  if (!statOf(path.join(dataDir, DATABASE))) return false;
  return reading(dataDir, (db) => !hasSchemaV2(db));
}

/**
 * The folder the session `id` was started in; undefined without one. For the reload of a
 * session whose history cannot be read (yet). A session can have written the database: a
 * computed column is not asked, and a folder longer than any path reads as null.
 */
export function storedFolder(env, home, id) {
  return reading(dataDirectory(env, home), (db) => {
    for (const table of ["session_v2", "session"]) {
      if (!isTable(db, table) || !hasColumns(db, table, ["id", "directory"])) continue;
      const row = db
        .prepare(
          `SELECT CASE WHEN octet_length(directory)<=4096 THEN directory END AS directory
           FROM ${table} WHERE id=?`,
        )
        .get(id);
      if (row) return row.directory;
    }
    return undefined;
  });
}

/**
 * Whether the account holds a credential. `auth list` without the account's
 * configuration leaves out those of providers only the configuration defines.
 */
export function storedCredential(env, home) {
  try {
    return reading(dataDirectory(env, home), (db) =>
      Boolean(db.prepare("SELECT 1 FROM credential LIMIT 1").get()),
    );
  } catch {
    return false;
  }
}

/** Changes whenever OpenCode 1 wrote to the database. */
function fingerprint(dataDir) {
  const file = path.join(dataDir, DATABASE);
  const main = statOf(file);
  const wal = statOf(`${file}-wal`);
  return `${main.size}:${main.mtimeMs}:${wal?.size || 0}`;
}

const copyName = (dataDir) =>
  new RegExp(
    `^${path.basename(dataDir).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.opencode1-\\d{4}-\\d{2}-\\d{2}(?:-\\d+)?$`,
  );
const partialPrefix = (dataDir) => `${path.basename(dataDir)}.opencode1-partial-`;

function entries(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function manifest(folder) {
  try {
    const file = path.join(folder, MANIFEST);
    if (!fs.lstatSync(file).isFile()) return null;
    const { createdAt, bytes, source } = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!Number.isFinite(Date.parse(createdAt)) || !Number.isSafeInteger(bytes))
      return null;
    return { createdAt, bytes, source };
  } catch {
    return null;
  }
}

function records(dataDir) {
  const parent = path.dirname(dataDir);
  const name = copyName(dataDir);
  return entries(parent)
    .filter((entry) => entry.isDirectory() && name.test(entry.name))
    .flatMap((entry) => {
      const folder = path.join(parent, entry.name);
      const record = manifest(folder);
      return record ? [{ name: entry.name, path: folder, ...record }] : [];
    });
}

const shown = ({ name, path: folder, bytes, createdAt }) => ({
  name,
  path: folder,
  bytes,
  createdAt,
});

/** The finished copies of `dataDir`, newest first. */
export function listCopies(dataDir) {
  try {
    return records(dataDir)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(shown);
  } catch (error) {
    throw refusal(error);
  }
}

/**
 * Removes a copy, finished or not. A managed account's sessions can write the folder it
 * lies in: `boundary` is the account's folder, which none of them can replace.
 */
const removeCopy = (folder, boundary = path.dirname(folder)) =>
  removeTree(boundary, path.relative(boundary, folder));

/** Deletes the copy `name`, one `listCopies` returned. */
export async function deleteCopy(dataDir, name, { boundary } = {}) {
  const found = listCopies(dataDir).find((copy) => copy.name === name);
  if (!found) throw problem(serverMessages.accounts.openCodeDataCopyNotFound, 404);
  try {
    await removeCopy(found.path, boundary);
  } catch (error) {
    throw refusal(error);
  }
  changed();
}

/** `act` on the entry `file` as opened, never on what a link there names. */
async function opened(file, act) {
  // Not waiting for the other end of a pipe.
  const handle = await openInside(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    return await act(handle);
  } finally {
    await handle.close();
  }
}

/**
 * Owner-only modes for the whole copy; returns the bytes of its files. `folder` is a
 * real path. The account's sessions may be changing the tree: modes change only on
 * what was opened without following a link.
 */
async function secure(folder) {
  await opened(folder, (handle) => handle.chmod(0o700));
  let bytes = 0;
  const entries = await inFolder(folder, async (at) =>
    fsp.readdir(await at(), { withFileTypes: true }),
  );
  for (const entry of entries) {
    const target = path.join(folder, entry.name);
    if (entry.isDirectory()) bytes += await secure(target);
    else if (entry.isFile())
      bytes += await opened(target, async (handle) => {
        const { mode, size, nlink } = await handle.stat();
        // Another name of the file may lie outside the copy; the copy made none itself.
        if (nlink === 1) await handle.chmod((mode & 0o700) | 0o400);
        return size;
      });
  }
  return bytes;
}

function freeName(dataDir, date) {
  const base = `${dataDir}.opencode1-${date.toLocaleDateString("sv-SE")}`;
  let target = base;
  for (let n = 2; fs.lstatSync(target, { throwIfNoEntry: false }); n++)
    target = `${base}-${n}`;
  return target;
}

/** Writes the folder of `dataDir` to `temporary`, the database through `db`. */
async function write(dataDir, db, temporary) {
  const source = await fsp.realpath(dataDir);
  await fsp.cp(source, temporary, {
    recursive: true,
    // Links stay links: what they point to is not the account's data.
    verbatimSymlinks: true,
    preserveTimestamps: true,
    filter: async (from) => {
      if (path.dirname(from) === source && DATABASE_FILES.has(path.basename(from)))
        return false;
      const stat = await fsp.lstat(from);
      // Sockets and pipes hold nothing.
      return stat.isFile() || stat.isDirectory() || stat.isSymbolicLink();
    },
  });
  await backup(db, path.join(temporary, DATABASE));
}

/**
 * The exclusive lock of an unmigrated database, or null when it is migrated: another
 * start got there first. Fails while any other process has it open (OpenCode 1 keeps
 * it open for as long as it runs).
 */
async function lock(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, DATABASE), { timeout: 0 });
  try {
    await whenFree(() => db.exec(LOCK));
    if (!hasSchemaV2(db)) return db;
  } catch (error) {
    db.close();
    // OpenCode 2 running on migrated data holds it too.
    if (isBusy(error) && !(await whenFree(() => needsCopy(dataDir)))) return null;
    throw error;
  }
  db.close();
  return null;
}

async function lockedCopy(dataDir, boundary) {
  const before = fingerprint(dataDir);
  const parent = path.dirname(dataDir);
  let temporary = null;
  // No process opens the database while the copy is taken.
  const db = await lock(dataDir);
  if (!db) return null;
  let open = true;
  try {
    const done = records(dataDir).find((record) => record.source === before);
    if (done) return shown(done);
    for (const entry of entries(parent))
      if (entry.name.startsWith(partialPrefix(dataDir)))
        await removeCopy(path.join(parent, entry.name), boundary);
    temporary = path.join(parent, `${partialPrefix(dataDir)}${randomUUID()}`);
    await fsp.mkdir(temporary, { mode: 0o700 });
    await write(dataDir, db, temporary);
    const bytes = await secure(await fsp.realpath(temporary));
    // Closing folds the WAL into the database: only now is its state settled.
    db.close();
    open = false;
    const createdAt = new Date();
    const record = { createdAt: createdAt.toISOString(), bytes };
    await fsp.writeFile(
      path.join(temporary, MANIFEST),
      JSON.stringify({ ...record, source: fingerprint(dataDir) }),
      { mode: 0o600 },
    );
    const target = freeName(dataDir, createdAt);
    await fsp.rename(temporary, target);
    temporary = null;
    changed();
    return { name: path.basename(target), path: target, ...record };
  } finally {
    if (open) db.close();
    if (temporary) await removeCopy(temporary, boundary);
  }
}

/**
 * A managed account's sessions can write their profile folder: a link there must not
 * make AgentPier copy another account's data into it.
 */
function confine(dataDir, boundary) {
  if (!boundary) return;
  safePath(path.join(dataDir, DATABASE), boundary);
  safePath(path.join(path.dirname(dataDir), "x"), boundary);
}

const running = new Map();

// The failures of this process's run, by data folder: `{ source, error }`. A background
// read repeats no failed copy of the same database (a full disk would fill again).
const failures = new Map();

const sourceOf = (dataDir) => {
  try {
    return fingerprint(dataDir);
  } catch {
    return "";
  }
};

function forget(dataDir) {
  if (failures.delete(dataDir)) changed();
}

function remember(dataDir, error) {
  // In use: nothing was copied, and it ends by itself.
  if (error.inUse) return;
  failures.set(dataDir, { source: sourceOf(dataDir), error });
  changed();
}

/** Why the last copy of `dataDir` failed, as long as its database is unchanged. */
export function copyProblem(dataDir) {
  const failure = failures.get(path.resolve(dataDir));
  return failure && failure.source === sourceOf(path.resolve(dataDir))
    ? failure.error
    : null;
}

/**
 * The copy of the unmigrated database in `dataDir`: a new one, the one already made
 * of its current state, or null when it is migrated. Calls at the same time share one.
 * `boundary`: the folder no link may lead out of.
 */
export function copyBeforeMigration(dataDir, { boundary } = {}) {
  const key = path.resolve(dataDir);
  let job = running.get(key);
  if (!job) {
    job = (async () => {
      try {
        confine(key, boundary);
        const copy = await lockedCopy(key, boundary);
        forget(key);
        return copy;
      } catch (error) {
        const failure = refusal(error);
        remember(key, failure);
        throw failure;
      }
    })().finally(() => running.delete(key));
    running.set(key, job);
  }
  return job;
}

/** `job`, or after `ms` the refusal that the copy is still being made. */
function within(job, ms) {
  let timer;
  const late = new Promise((_resolve, reject) => {
    timer = setTimeout(
      () =>
        reject(refused(serverMessages.accounts.openCodeDataCopying, { pending: true })),
      ms,
    );
  });
  return Promise.race([job, late]).finally(() => clearTimeout(timer));
}

async function folderBytes(folder) {
  let bytes = 0;
  for (const entry of await fsp.readdir(folder, { withFileTypes: true })) {
    const target = path.join(folder, entry.name);
    if (entry.isDirectory()) bytes += await folderBytes(target);
    else if (entry.isFile()) bytes += (await fsp.lstat(target)).size;
  }
  return bytes;
}

/**
 * Before a reload stops the old session: throws what would keep the copy from being
 * made. `others`: another session of the account runs; `running`: the reloaded one
 * does, and holds the database itself.
 */
async function checkCopy(dataDir, { others, running: holds }) {
  // It holds the database, which would read as "in use".
  if (running.has(dataDir))
    throw refused(serverMessages.accounts.openCodeDataCopying, { pending: true });
  forget(dataDir);
  if (!(await whenFree(() => needsCopy(dataDir)))) return;
  if (others) throw refused(serverMessages.accounts.openCodeDataInUse, { inUse: true });
  const parent = path.dirname(dataDir);
  await fsp.access(parent, fs.constants.W_OK);
  const { bavail, bsize } = await fs.promises.statfs(parent);
  if ((await folderBytes(dataDir)) > bavail * bsize)
    throw refused(serverMessages.accounts.openCodeDataCopyNoSpace);
  if (!holds) (await lock(dataDir))?.close();
}

/**
 * The guard before AgentPier runs `command`, an OpenCode binary, with `env`: every
 * such run goes through it (AccountStore.prepareData). An OpenCode 1 binary migrates
 * nothing; one whose version cannot be read counts as OpenCode 2.
 * `explicit`: the owner asked (a start, a reload), so a failed copy is tried again;
 * other callers wait at most `waitMs`. `check`: only `checkCopy`.
 */
export async function prepareData(
  env,
  command,
  { home, versions, boundary, explicit = false, waitMs = BACKGROUND_WAIT_MS, check },
) {
  const dataDir = dataDirectory(env, home);
  try {
    if (!statOf(path.join(dataDir, DATABASE))) return forget(dataDir);
  } catch (error) {
    throw refusal(error);
  }
  const version = await versions.read(command);
  if (version && Number(version.split(".")[0]) < 2) return;
  if (check) {
    try {
      return await checkCopy(dataDir, check);
    } catch (error) {
      throw refusal(error);
    }
  }
  const before = !explicit && copyProblem(dataDir);
  if (before) throw before;
  // A copy under way holds the database; asking it now would read as "in use".
  if (!running.has(dataDir)) {
    try {
      if (!(await whenFree(() => needsCopy(dataDir)))) return forget(dataDir);
    } catch (error) {
      const failure = refusal(error);
      remember(dataDir, failure);
      throw failure;
    }
  }
  const job = copyBeforeMigration(dataDir, { boundary });
  await (explicit ? job : within(job, waitMs));
}
