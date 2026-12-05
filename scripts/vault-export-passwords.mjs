// The SFTP passwords of `vault.mjs export`: the instance's password records are read
// from the vault's state folder as root (no link followed) and written back as the
// instance user, each to the file the server's file backend reads
// (<data>/ssh/passwords/<accessId>/<revision>, as SshPasswordStore keeps it). Only the
// catalog's current revision of an access is written there; older revisions of a known
// access are dropped with the vault's state; records of accesses the catalog does not
// know (or that no longer name a password) go to vault-export-orphans/passwords as JSON,
// where nothing reads them. No password reaches the output, an error or a log.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { passwordValue } from "../server/features/ssh/ssh-password-store.js";
import { parseRecord } from "../vault/password-files.mjs";
import { makeDirectory, syncDirectory } from "./vault-setup.mjs";

// A record holds at most a 64 KiB password (escaped in JSON) and a 16 KiB host key.
const maxRecordBytes = 1024 * 1024;
const identifier = /^[0-9a-f-]{36}$/;
const recordName = /^([0-9a-f-]{36})\.json$/;
const { O_CREAT, O_EXCL, O_NOFOLLOW, O_RDONLY, O_WRONLY } = fs.constants;

function readPlain(fsImpl, file, encoding) {
  const descriptor = fsImpl.openSync(file, O_RDONLY | O_NOFOLLOW);
  try {
    const stat = fsImpl.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maxRecordBytes) throw new Error("not a plain file");
    return fsImpl.readFileSync(descriptor, encoding);
  } finally {
    fsImpl.closeSync(descriptor);
  }
}

function lstatOrNull(fsImpl, file) {
  try {
    return fsImpl.lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * The instance's password records (passwords/<accessId>/<revision>.json below
 * `keyFolder`), sorted. No link is followed; anything in the folder that is not a usable
 * record (leftover temp files of an interrupted write aside) stops the export, because
 * the folder is deleted afterwards.
 */
export function readVaultPasswords(fsImpl, keyFolder) {
  const root = path.join(keyFolder, "passwords");
  const notRecord = (file) => new Error(`${file} is not a vault password record.`);
  const stat = lstatOrNull(fsImpl, root);
  if (!stat) return [];
  if (!stat.isDirectory())
    throw new Error(`${root} is not a directory; no password is read through it.`);
  const records = [];
  for (const accessId of fsImpl.readdirSync(root).sort()) {
    const folder = path.join(root, accessId);
    if (!identifier.test(accessId) || !fsImpl.lstatSync(folder).isDirectory())
      throw notRecord(folder);
    for (const name of fsImpl.readdirSync(folder).sort()) {
      if (name.startsWith(".tmp-")) continue;
      const file = path.join(folder, name);
      const revision = recordName.exec(name)?.[1];
      let record = null;
      try {
        if (revision)
          record = parseRecord(readPlain(fsImpl, file, "utf8"), accessId, revision);
      } catch {
        // Reported below.
      }
      if (!record) throw notRecord(file);
      records.push(record);
    }
  }
  return records;
}

// Creates or checks each folder below `base` (already checked to be the user's) one
// level at a time, so no folder is made through a link; new ones are 0700 and durable.
function ownFolder(fsImpl, base, parts, owner) {
  let current = base;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    if (!lstatOrNull(fsImpl, current)) makeDirectory(fsImpl, current);
    if (!fsImpl.lstatSync(current).isDirectory())
      throw new Error(`${current} is a symlink or not a directory`);
    // `ssh` keeps its own mode; the password and orphan folders are private.
    if (index === 0) continue;
    fsImpl.lchownSync(current, owner.uid, owner.gid);
    fsImpl.chmodSync(current, 0o700);
  }
  return current;
}

const stamp = () => new Date().toISOString().replace(/[-:.]/g, "");

/**
 * Writes `bytes` to `file` (0600, the owner's) through a temp file in its folder that is
 * renamed into place. An identical file is left (answers "kept"); a different one is
 * first renamed to `aside()` and its path returned; a link is refused.
 */
function writeSecret(fsImpl, file, bytes, owner, aside) {
  const directory = path.dirname(file);
  const existing = lstatOrNull(fsImpl, file);
  if (existing?.isSymbolicLink()) throw new Error(`${file} is a symlink`);
  if (existing && !existing.isFile()) throw new Error(`${file} is not a regular file`);
  if (existing) {
    let same = false;
    try {
      same = readPlain(fsImpl, file).equals(bytes);
    } catch {
      // A file that cannot be read is set aside as well.
    }
    if (same) return "kept";
  }
  const temporary = path.join(
    directory,
    `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    const descriptor = fsImpl.openSync(
      temporary,
      O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
      0o600,
    );
    try {
      fsImpl.writeFileSync(descriptor, bytes);
      fsImpl.fchmodSync(descriptor, 0o600);
      fsImpl.fchownSync(descriptor, owner.uid, owner.gid);
      fsImpl.fsyncSync(descriptor);
    } finally {
      fsImpl.closeSync(descriptor);
    }
    let asideFile = null;
    if (existing) {
      asideFile = aside();
      if (lstatOrNull(fsImpl, asideFile)) throw new Error(`${asideFile} exists already`);
      fsImpl.renameSync(file, asideFile);
      // It may hold a password: private, whatever mode it had.
      fsImpl.chmodSync(asideFile, 0o600);
      syncDirectory(fsImpl, path.dirname(asideFile));
    }
    fsImpl.renameSync(temporary, file);
    syncDirectory(fsImpl, directory);
    return asideFile;
  } finally {
    fsImpl.rmSync(temporary, { force: true });
  }
}

// The current password revision of each access that signs in with a password.
function currentRevisions(rows) {
  const current = new Map();
  for (const row of rows)
    if (
      row?.type === "sftp" &&
      row.auth === "password" &&
      identifier.test(row.id ?? "") &&
      identifier.test(row.credentialRevision ?? "")
    )
      current.set(row.id, row.credentialRevision);
  return current;
}

const usableAsFile = (password) => {
  try {
    passwordValue(password);
    return true;
  } catch {
    return false;
  }
};

/**
 * Runs inside `asUser`. `rows` are the catalog's sftpHosts. Answers
 * { written: [{ accessId, revision, file, aside }], orphans: [file], stale: number,
 *   missing: [{ accessId, revision }], unusable: [file] } — `aside` is null, "kept"
 * for an identical file, or the path the different file was moved to; `unusable` are
 * orphans of current revisions the file backend cannot read (over 1024 bytes, or a
 * line break or NUL).
 */
export function writeVaultPasswords(options, { real, owner, records, rows }) {
  const { fs: fsImpl } = options;
  const current = currentRevisions(rows);
  const orphanFolder = ["ssh", "vault-export-orphans", "passwords"];
  const orphanFile = (name) =>
    path.join(ownFolder(fsImpl, real, orphanFolder, owner), name);
  const result = { written: [], orphans: [], stale: 0, missing: [], unusable: [] };
  for (const record of records) {
    const { accessId, revision, password } = record;
    const revisionNow = current.get(accessId);
    if (revisionNow && revisionNow !== revision) {
      result.stale += 1;
      continue;
    }
    if (revisionNow && usableAsFile(password)) {
      const folder = ownFolder(fsImpl, real, ["ssh", "passwords", accessId], owner);
      const file = path.join(folder, revision);
      const aside = writeSecret(fsImpl, file, Buffer.from(password), owner, () =>
        orphanFile(`${accessId}.${revision}.before-export-${stamp()}`),
      );
      result.written.push({ accessId, revision, file, aside });
      continue;
    }
    const { host, port, username, hostKey } = record;
    const text = JSON.stringify(
      { accessId, revision, host, port, username, hostKey, password },
      null,
      2,
    );
    const file = orphanFile(`${accessId}.${revision}.json`);
    writeSecret(fsImpl, file, Buffer.from(`${text}\n`), owner, () =>
      orphanFile(`${accessId}.${revision}.json.before-export-${stamp()}`),
    );
    (revisionNow ? result.unusable : result.orphans).push(file);
  }
  for (const [accessId, revision] of current) {
    if (result.written.some((entry) => entry.accessId === accessId)) continue;
    const file = path.join(real, "ssh", "passwords", accessId, revision);
    if (!lstatOrNull(fsImpl, file)) result.missing.push({ accessId, revision });
  }
  return result;
}

/** The export's lines about passwords: counts, access ids and paths, never a value. */
export function passwordLines({ written, orphans, stale, missing, unusable }) {
  const lines = [`Exported ${written.length} password(s).`];
  for (const { accessId, file, aside } of written) {
    lines.push(`  password of access ${accessId}: ${file}`);
    if (aside && aside !== "kept")
      lines.push(`    the different file that was there is kept as ${aside}`);
  }
  if (orphans.length) {
    lines.push(
      "Passwords of accesses the catalog does not know were written to (they hold the password in plain text; delete them once they are not needed):",
      ...orphans.map((file) => `  ${file}`),
    );
  }
  if (unusable.length) {
    lines.push(
      "Passwords AgentPier cannot read from a file (over 1024 bytes, or a line break) were written to:",
      ...unusable.map((file) => `  ${file}`),
    );
  }
  if (stale)
    lines.push(
      `${stale} older password revision(s) of known accesses were dropped; the current ones are exported.`,
    );
  for (const { accessId, revision } of missing)
    lines.push(
      `password missing: access ${accessId} (revision ${revision}) is neither in the vault nor a file; enter its password again in AgentPier.`,
    );
  return lines;
}
