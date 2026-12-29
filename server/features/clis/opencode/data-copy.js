// OpenCode 2 migrates an OpenCode 1 database in place, on its first use by any command,
// and there is no way back. Before an OpenCode 2 process touches such data, the whole
// data folder is copied beside it as `<folder>.opencode1-<date>`; the owner can delete
// a copy. The copies hold logins (`auth.json`, the database): owner-only modes, and
// their content reaches no log and no browser answer.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { backup, DatabaseSync } from "node:sqlite";
import { serverMessages } from "../../../lib/i18n/de.js";
import { problem } from "../../../lib/storage.js";
import { safePath } from "../../plugins/plugin-schema.js";
import { dataRoot } from "./profile.js";

const DATABASE = "opencode.db";
// The database is copied through SQLite, which folds its WAL in.
const DATABASE_FILES = new Set(
  ["", "-wal", "-shm", "-journal"].map((suffix) => `${DATABASE}${suffix}`),
);
// What makes a finished copy one; written before the copy gets its name.
const MANIFEST = ".agentpier-copy.json";
const BUSY_MS = 1000;

const listeners = new Set();
/** `listener()` runs after a copy was made or deleted; returns how to stop. */
export function onCopiesChanged(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const changed = () => {
  for (const listener of listeners) listener();
};

// A system error's code: its message would name private paths.
const reasonOf = (error) =>
  typeof error.code === "string" && !error.code.startsWith("ERR_")
    ? error.code
    : error.errstr || error.message;

/** The refusal of an OpenCode 2 start; `inUse`: another process holds the database. */
function refusal(error) {
  if (error.code === "OPENCODE_DATA_COPY_FAILED") return error;
  const inUse = /database is (?:locked|busy)/i.test(error.message);
  return Object.assign(
    problem(
      inUse
        ? serverMessages.accounts.openCodeDataInUse
        : serverMessages.accounts.openCodeDataCopyFailed(reasonOf(error)),
      409,
    ),
    { code: "OPENCODE_DATA_COPY_FAILED", inUse },
  );
}

const statOf = (file) => fs.statSync(file, { throwIfNoEntry: false });

/** Whether `dataDir` holds a database OpenCode 2 has not migrated (no `session_v2`). */
export function needsCopy(dataDir) {
  const file = path.join(dataDir, DATABASE);
  if (!statOf(file)) return false;
  const db = new DatabaseSync(file, { readOnly: true, timeout: BUSY_MS });
  try {
    return !db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2'")
      .get();
  } finally {
    db.close();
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
  return records(dataDir)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(shown);
}

/** Deletes the copy `name`, one `listCopies` returned. */
export async function deleteCopy(dataDir, name) {
  const found = records(dataDir).find((record) => record.name === name);
  if (!found) throw problem(serverMessages.accounts.openCodeDataCopyNotFound, 404);
  await fsp.rm(found.path, { recursive: true, force: true });
  changed();
}

/** Owner-only modes for the whole copy; returns the bytes of its files. */
async function secure(folder) {
  await fsp.chmod(folder, 0o700);
  let bytes = 0;
  for (const entry of await fsp.readdir(folder, { withFileTypes: true })) {
    const target = path.join(folder, entry.name);
    if (entry.isDirectory()) bytes += await secure(target);
    else if (entry.isFile()) {
      const { mode, size } = await fsp.stat(target);
      await fsp.chmod(target, (mode & 0o700) | 0o400);
      bytes += size;
    }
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

async function lockedCopy(dataDir) {
  const before = fingerprint(dataDir);
  const parent = path.dirname(dataDir);
  let temporary = null;
  const db = new DatabaseSync(path.join(dataDir, DATABASE), { timeout: BUSY_MS });
  let open = true;
  try {
    // Fails while any other process has the database open (OpenCode 1 keeps it open
    // for as long as it runs); no process opens it while the copy is taken.
    db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN IMMEDIATE; COMMIT");
    const done = records(dataDir).find((record) => record.source === before);
    if (done) return shown(done);
    for (const entry of entries(parent))
      if (entry.name.startsWith(partialPrefix(dataDir)))
        await fsp.rm(path.join(parent, entry.name), { recursive: true, force: true });
    temporary = path.join(parent, `${partialPrefix(dataDir)}${randomUUID()}`);
    await fsp.mkdir(temporary, { mode: 0o700 });
    await write(dataDir, db, temporary);
    const bytes = await secure(temporary);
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
    if (temporary) await fsp.rm(temporary, { recursive: true, force: true });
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

/**
 * The copy of the unmigrated database in `dataDir`: a new one, or the one already made
 * of its current state. Calls at the same time share one. `boundary`: the folder no
 * link may lead out of.
 */
export function copyBeforeMigration(dataDir, { boundary } = {}) {
  const key = path.resolve(dataDir);
  let job = running.get(key);
  if (!job) {
    job = (async () => {
      try {
        confine(key, boundary);
        return await lockedCopy(key);
      } catch (error) {
        throw refusal(error);
      }
    })().finally(() => running.delete(key));
    running.set(key, job);
  }
  return job;
}

/**
 * The guard before AgentPier runs `command`, an OpenCode binary, with `env`: every
 * such run goes through it (AccountStore.prepareData). An OpenCode 1 binary migrates
 * nothing; one whose version cannot be read counts as OpenCode 2.
 */
export async function prepareData(env, command, { home, versions, boundary }) {
  const dataDir = path.resolve(dataRoot(env, home));
  try {
    // A copy under way holds the database; asking it now would read as "in use".
    if (!running.has(dataDir) && !needsCopy(dataDir)) return;
  } catch (error) {
    throw refusal(error);
  }
  const version = await versions.read(command);
  if (version && Number(version.split(".")[0]) < 2) return;
  await copyBeforeMigration(dataDir, { boundary });
}
