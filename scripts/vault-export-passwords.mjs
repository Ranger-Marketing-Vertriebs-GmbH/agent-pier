// The SFTP passwords of `vault.mjs export`: the instance's password records are read
// from the vault's state folder as root (no link followed) and written back as the
// instance user, each to the file the server's file backend reads
// (<data>/ssh/passwords/<accessId>/<revision>, as SshPasswordStore keeps it). Only the
// catalog's current revision of an access is written there. Records of an access the
// catalog knows are otherwise dropped with the vault's state (older revisions, or an
// access that no longer signs in with a password), except that older revisions of an
// access whose current password is lost are kept: one may be its only copy left. Kept
// records and those of accesses the catalog does not know go to
// vault-export-orphans/passwords as JSON, where nothing reads them. No password reaches
// the output, an error or a log.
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

/** A regular file's content, opened without following a link, at most 1 MiB. */
export function readPlain(fsImpl, file, encoding) {
  const descriptor = fsImpl.openSync(file, O_RDONLY | O_NOFOLLOW);
  try {
    const stat = fsImpl.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maxRecordBytes) throw new Error("not a plain file");
    return fsImpl.readFileSync(descriptor, encoding);
  } finally {
    fsImpl.closeSync(descriptor);
  }
}

export function lstatOrNull(fsImpl, file) {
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

/**
 * Creates or checks each folder below `base` (already checked to be the user's) one
 * level at a time, so no folder is made through a link; new ones are 0700 and durable.
 * The folders from `parts[privateFrom]` on become the owner's and 0700; the ones before
 * keep their own mode (as `ssh` does).
 */
export function ownFolder(fsImpl, base, parts, owner, privateFrom = 1) {
  let current = base;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    if (!lstatOrNull(fsImpl, current)) makeDirectory(fsImpl, current);
    if (!fsImpl.lstatSync(current).isDirectory())
      throw new Error(`${current} is a symlink or not a directory`);
    if (index < privateFrom) continue;
    fsImpl.lchownSync(current, owner.uid, owner.gid);
    fsImpl.chmodSync(current, 0o700);
  }
  return current;
}

export const stamp = () => new Date().toISOString().replace(/[-:.]/g, "");

/**
 * Writes `bytes` to `file` (0600, the owner's) through a temp file in its folder that is
 * renamed into place. An identical file the server would read (SshPasswordStore.read:
 * the owner's, one link, no group or other bits) is left (answers "kept"); an identical
 * one it would refuse is replaced; a different one is first renamed to `aside()` and its
 * path returned; a link is refused.
 */
export function writeSecret(fsImpl, file, bytes, owner, aside) {
  const directory = path.dirname(file);
  let existing = lstatOrNull(fsImpl, file);
  if (existing?.isSymbolicLink()) throw new Error(`${file} is a symlink`);
  if (existing && !existing.isFile()) throw new Error(`${file} is not a regular file`);
  if (existing) {
    let same = false;
    try {
      same = readPlain(fsImpl, file).equals(bytes);
    } catch {
      // A file that cannot be read is set aside as well.
    }
    const readable =
      existing.uid === owner.uid && existing.nlink === 1 && !(existing.mode & 0o077);
    if (same && readable) return "kept";
    // The same bytes need no copy aside: the file is only replaced.
    if (same) existing = null;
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

const validId = (value) => typeof value === "string" && identifier.test(value);

// Rows the server's validation (sftp-host-access.js) shapes without a password: an SSH
// access, or an SFTP access that signs in with a key. Their records are dropped.
const withoutPassword = (row) =>
  row.type === "ssh" || (row.type === "sftp" && row.auth === "key");

// The current password revision of every other row (password accesses and rows of an
// unknown shape, which might be one); null without a valid one (as the drain leaves a
// restored row whose password was found nowhere): its password is missing, not removed.
function currentRevisions(rows) {
  const current = new Map();
  for (const row of rows)
    if (row && validId(row.id) && !withoutPassword(row))
      current.set(
        row.id,
        validId(row.credentialRevision) ? row.credentialRevision : null,
      );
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
 * { written: [{ accessId, revision, file, aside }], orphans: [file], dropped: number,
 *   missing: [{ accessId, revision (null: none), kept }], unusable: [file] }: `aside` is null,
 * "kept" for an identical file, or the path the different file was moved to; `dropped`
 * counts records of known accesses that are not written anywhere; `kept` counts the
 * older revisions of a missing password written to the orphans; `unusable` are orphans
 * of current revisions the file backend cannot read (over 1024 bytes, or a line break
 * or NUL).
 */
export function writeVaultPasswords(options, { real, owner, records, rows }) {
  const { fs: fsImpl } = options;
  const current = currentRevisions(rows);
  const known = new Set(rows.map((row) => row?.id).filter(validId));
  const orphanFolder = ["ssh", "vault-export-orphans", "passwords"];
  const orphanFile = (name) =>
    path.join(ownFolder(fsImpl, real, orphanFolder, owner), name);
  const writeOrphan = (record) => {
    const { accessId, revision, host, port, username, hostKey, password } = record;
    const text = JSON.stringify(
      { accessId, revision, host, port, username, hostKey, password },
      null,
      2,
    );
    const file = orphanFile(`${accessId}.${revision}.json`);
    writeSecret(fsImpl, file, Buffer.from(`${text}\n`), owner, () =>
      orphanFile(`${accessId}.${revision}.json.before-export-${stamp()}`),
    );
    return file;
  };
  const result = { written: [], orphans: [], dropped: 0, missing: [], unusable: [] };
  // Older revisions per access, decided once it is known whether the current one is.
  const older = new Map();
  // Accesses whose current password went to the orphans as unusable: not missing.
  const unusableAccesses = new Set();
  for (const record of records) {
    const { accessId, revision, password } = record;
    const revisionNow = current.get(accessId);
    if (!known.has(accessId)) {
      result.orphans.push(writeOrphan(record));
      continue;
    }
    // A known access that positively signs in without a password: the server would
    // remove its records too.
    if (!current.has(accessId)) {
      result.dropped += 1;
      continue;
    }
    if (revisionNow !== revision) {
      older.set(accessId, [...(older.get(accessId) ?? []), record]);
      continue;
    }
    if (!usableAsFile(password)) {
      result.unusable.push(writeOrphan(record));
      unusableAccesses.add(accessId);
      continue;
    }
    const folder = ownFolder(fsImpl, real, ["ssh", "passwords", accessId], owner);
    const file = path.join(folder, revision);
    const aside = writeSecret(fsImpl, file, Buffer.from(password), owner, () =>
      orphanFile(`${accessId}.${revision}.before-export-${stamp()}`),
    );
    result.written.push({ accessId, revision, file, aside });
  }
  for (const [accessId, revision] of current) {
    const kept = older.get(accessId) ?? [];
    const present =
      unusableAccesses.has(accessId) ||
      (revision !== null &&
        (result.written.some((entry) => entry.accessId === accessId) ||
          lstatOrNull(fsImpl, path.join(real, "ssh", "passwords", accessId, revision))));
    if (present) {
      result.dropped += kept.length;
      continue;
    }
    for (const record of kept) result.orphans.push(writeOrphan(record));
    result.missing.push({ accessId, revision, kept: kept.length });
  }
  return result;
}

/** The export's lines about passwords: counts, access ids and paths, never a value. */
export function passwordLines({ written, orphans, dropped, missing, unusable }) {
  const lines = [`Exported ${written.length} password(s).`];
  for (const { accessId, file, aside } of written) {
    lines.push(`  password of access ${accessId}: ${file}`);
    if (aside && aside !== "kept")
      lines.push(`    the different file that was there is kept as ${aside}`);
  }
  if (orphans.length) {
    lines.push(
      "Password records AgentPier does not use (accesses the catalog does not know, or older revisions of a missing password) were written to (they hold the password in plain text; delete them once they are not needed):",
      ...orphans.map((file) => `  ${file}`),
    );
  }
  if (unusable.length) {
    lines.push(
      "Passwords AgentPier cannot read from a file (over 1024 bytes, or a line break) were written to (enter a password AgentPier can use for these accesses):",
      ...unusable.map((file) => `  ${file}`),
    );
  }
  if (dropped)
    lines.push(
      `${dropped} password record(s) AgentPier no longer uses (older revisions, or accesses that no longer sign in with a password) were dropped.`,
    );
  for (const { accessId, revision, kept } of missing) {
    lines.push(
      revision
        ? `password missing: access ${accessId} (revision ${revision}) is neither in the vault nor a file; enter its password again in AgentPier.`
        : `password missing: access ${accessId} names no current password; enter its password again in AgentPier.`,
    );
    if (kept)
      lines.push(
        `    ${kept} older record(s) of this access were kept in vault-export-orphans/passwords.`,
      );
  }
  return lines;
}
