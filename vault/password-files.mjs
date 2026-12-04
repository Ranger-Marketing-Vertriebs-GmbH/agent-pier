// SFTP password records of one vault instance, one file per (access, revision):
// <root>/<accessId>/<revision>.json, mode 0600 in 0700 folders. A record binds the
// password to the host, port, user name and host key it may be used with. Errors carry
// a code and never a field value.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ssh2 from "ssh2";
import { pinnedKey } from "../server/features/sftp/sftp-sign-in.js";

const { utils } = ssh2;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export const maxPasswords = 1000;
export const maxRevisions = 8;
export const maxPasswordBytes = 65536;
export const maxHostKeyBytes = 16384;

const identifier = /^[0-9a-f-]{36}$/;
const recordName = /^([0-9a-f-]{36})\.json$/;
const username = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/;
// Whitespace and control characters (C0, DEL, C1) never belong in a host name.
const badHostCharacter = /[\s\p{Cc}]/u;
const hostKeyTypes = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
]);
const bindingFields = ["host", "port", "username", "hostKey"];

const failure = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => failure("VAULT_PASSWORD_INVALID", "The password record is invalid");
const conflict = () =>
  failure("VAULT_PASSWORD_CONFLICT", "A different password record exists already");
const limit = () =>
  failure("VAULT_PASSWORD_LIMIT", "The vault holds the most passwords it allows");

const validId = (value) => typeof value === "string" && identifier.test(value);

function validHost(value) {
  if (typeof value !== "string" || !value || badHostCharacter.test(value)) return false;
  return Buffer.byteLength(value) <= 253;
}

function validHostKey(value) {
  if (typeof value !== "string" || Buffer.byteLength(value) > maxHostKeyBytes)
    return false;
  const pin = pinnedKey(value);
  if (!pin || !hostKeyTypes.has(pin.type)) return false;
  let key;
  try {
    key = utils.parseKey(value);
  } catch {
    return false;
  }
  if (!key || key instanceof Error || Array.isArray(key)) return false;
  return key.type === pin.type && !key.isPrivateKey();
}

// The password as text: a string of well-formed UTF-16 or bytes of valid UTF-8,
// 1 to maxPasswordBytes bytes long.
function passwordText(value) {
  let text = value;
  if (Buffer.isBuffer(value)) {
    try {
      text = strictUtf8.decode(value);
    } catch {
      return null;
    }
  }
  if (typeof text !== "string" || !text || !text.isWellFormed()) return null;
  return Buffer.byteLength(text) <= maxPasswordBytes ? text : null;
}

// The record as stored, or null when any field is out of bounds.
function normalized(record) {
  if (!record || typeof record !== "object") return null;
  const { accessId, revision, host, port, username: user, hostKey } = record;
  if (!validId(accessId) || !validId(revision) || !validHost(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof user !== "string" || !username.test(user) || !validHostKey(hostKey))
    return null;
  const password = passwordText(record.password);
  if (password === null) return null;
  return { accessId, revision, host, port, username: user, hostKey, password };
}

function fsyncFolder(folder) {
  const directory = fs.openSync(folder, "r");
  try {
    fs.fsyncSync(directory);
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EISDIR"].includes(error.code)) throw error;
  } finally {
    fs.closeSync(directory);
  }
}

function readNames(folder) {
  try {
    return fs.readdirSync(folder);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
}

export class PasswordFiles {
  #root;

  #maxPasswords;

  constructor({ root, maxPasswords: most = maxPasswords }) {
    this.#root = root;
    this.#maxPasswords = most;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
  }

  get root() {
    return this.#root;
  }

  /**
   * Stores a record: "stored" when written, "same" when an identical one is there. A
   * different record under the same revision is a conflict; a broken file is replaced.
   * Synchronous from the room check to the write, so concurrent requests of one
   * instance cannot both pass it.
   */
  put(record) {
    const stored = normalized(record);
    if (!stored) throw invalid();
    const { accessId, revision } = stored;
    const folder = path.join(this.#root, accessId);
    const target = path.join(folder, `${revision}.json`);
    const present = this.get(accessId, revision);
    if (present) {
      const same = Object.keys(stored).every((field) => present[field] === stored[field]);
      if (!same) throw conflict();
      return "same";
    }
    if (!fs.existsSync(target)) {
      if (this.count() + 1 > this.#maxPasswords) throw limit();
      if (this.#revisionNames(accessId).length + 1 > maxRevisions) throw limit();
    }
    this.#write(folder, target, JSON.stringify({ version: 1, ...stored }));
    return "stored";
  }

  /** The full record, password included, or null when absent or broken. */
  get(accessId, revision) {
    if (!validId(accessId) || !validId(revision)) return null;
    let content;
    try {
      content = JSON.parse(
        fs.readFileSync(path.join(this.#root, accessId, `${revision}.json`), "utf8"),
      );
    } catch {
      return null;
    }
    if (content?.version !== 1 || typeof content.password !== "string") return null;
    const record = normalized(content);
    if (!record || record.accessId !== accessId || record.revision !== revision)
      return null;
    return record;
  }

  /** The revisions and bindings of an access, sorted by revision; never a password. */
  list(accessId) {
    if (!validId(accessId)) return [];
    const entries = [];
    for (const revision of this.#revisionNames(accessId).sort()) {
      const record = this.get(accessId, revision);
      if (!record) continue;
      const entry = { revision };
      for (const field of bindingFields) entry[field] = record[field];
      entries.push(entry);
    }
    return entries;
  }

  /**
   * Removes one revision (`revision`), all but one (`keepRevision`) or all records of
   * an access, and answers how many files it removed.
   */
  remove(accessId, { revision, keepRevision } = {}) {
    if (!validId(accessId)) throw invalid();
    if (revision !== undefined && keepRevision !== undefined) throw invalid();
    if (revision !== undefined && !validId(revision)) throw invalid();
    if (keepRevision !== undefined && !validId(keepRevision)) throw invalid();
    const folder = path.join(this.#root, accessId);
    let removed = 0;
    for (const name of this.#revisionNames(accessId)) {
      if (revision !== undefined && name !== revision) continue;
      if (keepRevision !== undefined && name === keepRevision) continue;
      try {
        fs.unlinkSync(path.join(folder, `${name}.json`));
        removed += 1;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    if (removed > 0) fsyncFolder(folder);
    if (this.#revisionNames(accessId).length === 0) this.#removeFolder(folder);
    return removed;
  }

  /**
   * How many record files the instance holds, counted by name: reading every record
   * (up to 64 KiB each) on each put would cost far more than a broken file can skew.
   */
  count() {
    let total = 0;
    for (const accessId of readNames(this.#root))
      if (validId(accessId)) total += this.#revisionNames(accessId).length;
    return total;
  }

  #revisionNames(accessId) {
    const names = [];
    for (const name of readNames(path.join(this.#root, accessId))) {
      const match = recordName.exec(name);
      if (match) names.push(match[1]);
    }
    return names;
  }

  // Leftover temp files of an interrupted write go with the folder.
  #removeFolder(folder) {
    for (const name of readNames(folder))
      if (name.startsWith(".tmp-")) fs.rmSync(path.join(folder, name), { force: true });
    try {
      fs.rmdirSync(folder);
    } catch (error) {
      if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) return;
      throw error;
    }
    fsyncFolder(this.#root);
  }

  // Temp file, fsync, rename, fsync of the folder (as KeyFiles).
  #write(folder, target, text) {
    if (!fs.existsSync(folder)) {
      fs.mkdirSync(folder, { mode: 0o700 });
      fsyncFolder(this.#root);
    }
    fs.chmodSync(folder, 0o700);
    const temp = path.join(folder, `.tmp-${randomBytes(8).toString("hex")}`);
    try {
      const fd = fs.openSync(temp, "wx", 0o600);
      try {
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, target);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
    fsyncFolder(folder);
  }
}
