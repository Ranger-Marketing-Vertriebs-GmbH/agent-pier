// The vault access key file: 32 random bytes as base64url (43 characters, no newline)
// in <data>/vault-access/key, folder 0700 and file 0600, owned by the server's user. The
// server sends the key with every vault request; install hands the vault its digest.
// Errors carry a code, a fixed message and a short non-secret `reason`: never the path
// or the file's content.
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { codedError } from "./ssh-agent-shared.js";
import { validAccessKey } from "./vault-access-wire.js";

const KEY_LENGTH = 43;

/**
 * Reasons: folder-missing, folder-type, folder-owner, folder-mode, file-missing,
 * file-type, file-owner, file-mode, file-length, file-alphabet, read-failed,
 * write-failed.
 */
const unusable = (reason) =>
  Object.assign(
    codedError("VAULT_ACCESS_KEY_UNUSABLE", "The vault access key file is unusable"),
    { reason },
  );

export const accessKeyFolder = (dataDir) => path.join(dataDir, "vault-access");
export const accessKeyFile = (dataDir) => path.join(accessKeyFolder(dataDir), "key");

function checkFolder(folder, uid) {
  let stat;
  try {
    stat = fs.lstatSync(folder);
  } catch (error) {
    throw unusable(error?.code === "ENOENT" ? "folder-missing" : "read-failed");
  }
  if (!stat.isDirectory()) throw unusable("folder-type");
  if (stat.uid !== uid) throw unusable("folder-owner");
  if ((stat.mode & 0o777) !== 0o700) throw unusable("folder-mode");
}

function openReason(error) {
  if (error?.code === "ENOENT") return "file-missing";
  // O_NOFOLLOW on a link: ELOOP (Linux, macOS) or EMLINK (FreeBSD).
  if (error?.code === "ELOOP" || error?.code === "EMLINK") return "file-type";
  return "read-failed";
}

/** The key of `dataDir`; VAULT_ACCESS_KEY_UNUSABLE unless every check passes. */
export function readAccessKey(dataDir, { uid = process.geteuid() } = {}) {
  checkFolder(accessKeyFolder(dataDir), uid);
  let fd;
  try {
    fd = fs.openSync(
      accessKeyFile(dataDir),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
  } catch (error) {
    throw unusable(openReason(error));
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw unusable("file-type");
    if (stat.uid !== uid) throw unusable("file-owner");
    if ((stat.mode & 0o777) !== 0o600) throw unusable("file-mode");
    if (stat.size !== KEY_LENGTH) throw unusable("file-length");
    const buffer = Buffer.alloc(KEY_LENGTH + 1);
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (read !== KEY_LENGTH) throw unusable("file-length");
    const key = buffer.toString("ascii", 0, read);
    if (!validAccessKey(key)) throw unusable("file-alphabet");
    return key;
  } catch (error) {
    if (error?.code === "VAULT_ACCESS_KEY_UNUSABLE") throw error;
    throw unusable("read-failed");
  } finally {
    fs.closeSync(fd);
  }
}

// Makes the link durable: a link lost on power loss would make a new key that no
// longer matches the digest the vault holds. Best effort where a platform refuses
// fsync on a directory.
function syncFolder(folder) {
  let fd;
  try {
    fd = fs.openSync(folder, fs.constants.O_RDONLY);
    fs.fsyncSync(fd);
  } catch {
    // Some file systems answer EINVAL for a directory fsync.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// Writes a fresh key under a temp name and links it into place; EEXIST on the link
// means another process made the key first, and theirs is kept.
function createKeyFile(folder) {
  const file = path.join(folder, "key");
  const temp = path.join(folder, `key.${randomUUID()}.tmp`);
  const fd = fs.openSync(
    temp,
    fs.constants.O_CREAT |
      fs.constants.O_EXCL |
      fs.constants.O_WRONLY |
      fs.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeSync(fd, randomBytes(32).toString("base64url"));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.linkSync(temp, file);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
  syncFolder(folder);
}

/** The key of `dataDir`, made first when the file is missing. */
export function ensureAccessKey(dataDir, { uid = process.geteuid() } = {}) {
  const folder = accessKeyFolder(dataDir);
  try {
    fs.mkdirSync(folder, { mode: 0o700 });
    // Through the umask; only a folder this call made is set, never someone else's.
    fs.chmodSync(folder, 0o700);
  } catch (error) {
    if (error?.code !== "EEXIST") throw unusable("write-failed");
  }
  checkFolder(folder, uid);
  let missing = false;
  try {
    fs.lstatSync(accessKeyFile(dataDir));
  } catch (error) {
    if (error?.code !== "ENOENT") throw unusable("read-failed");
    missing = true;
  }
  if (missing) {
    try {
      createKeyFile(folder);
    } catch {
      throw unusable("write-failed");
    }
  }
  return readAccessKey(dataDir, { uid });
}
