// The vault access key file: 32 random bytes as base64url (43 characters, no newline)
// in <data>/vault-access/key, folder 0700 and file 0600, owned by the server's user. The
// server sends the key with every vault request; install hands the vault its digest.
// Errors carry a code and a fixed message: never the path or the file's content.
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { codedError } from "./ssh-agent-shared.js";
import { validAccessKey } from "./vault-access-wire.js";

const KEY_LENGTH = 43;

const unusable = () =>
  codedError("VAULT_ACCESS_KEY_UNUSABLE", "The vault access key file is unusable");

export const accessKeyFolder = (dataDir) => path.join(dataDir, "vault-access");
export const accessKeyFile = (dataDir) => path.join(accessKeyFolder(dataDir), "key");

function checkFolder(folder, uid) {
  let stat;
  try {
    stat = fs.lstatSync(folder);
  } catch {
    throw unusable();
  }
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700)
    throw unusable();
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
  } catch {
    throw unusable();
  }
  try {
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== uid ||
      (stat.mode & 0o777) !== 0o600 ||
      stat.size !== KEY_LENGTH
    )
      throw unusable();
    const buffer = Buffer.alloc(KEY_LENGTH + 1);
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const key = buffer.toString("ascii", 0, read);
    if (read !== KEY_LENGTH || !validAccessKey(key)) throw unusable();
    return key;
  } catch (error) {
    if (error?.code === "VAULT_ACCESS_KEY_UNUSABLE") throw error;
    throw unusable();
  } finally {
    fs.closeSync(fd);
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
}

/** The key of `dataDir`, made first when the file is missing. */
export function ensureAccessKey(dataDir, { uid = process.geteuid() } = {}) {
  const folder = accessKeyFolder(dataDir);
  try {
    fs.mkdirSync(folder, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== "EEXIST") throw unusable();
  }
  checkFolder(folder, uid);
  let missing = false;
  try {
    fs.lstatSync(accessKeyFile(dataDir));
  } catch (error) {
    if (error?.code !== "ENOENT") throw unusable();
    missing = true;
  }
  if (missing) {
    try {
      createKeyFile(folder);
    } catch {
      throw unusable();
    }
  }
  return readAccessKey(dataDir, { uid });
}
