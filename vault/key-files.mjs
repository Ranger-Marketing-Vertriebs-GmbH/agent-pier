// Private-key storage of one vault instance. Keys live as unencrypted files named by the
// SHA-256 hex of their public blob. Errors carry a code and never contain key material.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ssh2 from "ssh2";

const { utils } = ssh2;
const keyTypes = new Set([
  "ssh-ed25519",
  "ssh-rsa",
  "ecdsa-sha2-nistp256",
  "ecdsa-sha2-nistp384",
  "ecdsa-sha2-nistp521",
]);
const suffix = ".key";

function unsupported() {
  return Object.assign(new Error("SSH key type or format not supported"), {
    code: "VAULT_KEY_UNSUPPORTED",
  });
}

// Also used by the setup command (scripts/vault-export.mjs) to name keys it exports.
export function parsePrivate(text) {
  if (typeof text !== "string") throw unsupported();
  let key;
  try {
    key = utils.parseKey(text);
  } catch {
    throw unsupported();
  }
  if (!key || key instanceof Error || Array.isArray(key)) throw unsupported();
  if (!key.isPrivateKey() || !keyTypes.has(key.type)) throw unsupported();
  const blob = key.getPublicSSH();
  if (!Buffer.isBuffer(blob)) throw unsupported();
  return { blob, publicKey: `${key.type} ${blob.toString("base64")}` };
}

export function nameOf(blob) {
  return `${createHash("sha256").update(blob).digest("hex")}${suffix}`;
}

export class KeyFiles {
  #root;

  constructor({ root }) {
    this.#root = root;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
  }

  get root() {
    return this.#root;
  }

  // Stores the key unless a usable file of the same key is there already: a truncated or
  // otherwise broken file (a power loss before its data reached the disk) is replaced.
  // Callers delete their own copy on the strength of this write, so it is durable.
  put(keyText) {
    const { blob, publicKey } = parsePrivate(keyText);
    const target = path.join(this.#root, nameOf(blob));
    if (!this.#holds(target, blob)) this.#write(target, keyText);
    return { blob, publicKey };
  }

  #holds(target, blob) {
    let text;
    try {
      text = fs.readFileSync(target, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
    try {
      return parsePrivate(text).blob.equals(blob);
    } catch {
      return false;
    }
  }

  // Temp file, fsync, rename, fsync of the folder. On macOS fsync does not flush the
  // drive cache (F_FULLFSYNC would), and Node's fs offers no F_FULLFSYNC without a native
  // addon, so plain fsync is what the vault gets there.
  #write(target, keyText) {
    const temp = path.join(this.#root, `.tmp-${randomBytes(8).toString("hex")}`);
    try {
      const fd = fs.openSync(temp, "wx", 0o600);
      try {
        fs.writeFileSync(fd, keyText);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, target);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
    const directory = fs.openSync(this.#root, "r");
    try {
      fs.fsyncSync(directory);
    } catch (error) {
      if (!["EINVAL", "ENOTSUP", "EISDIR"].includes(error.code)) throw error;
    } finally {
      fs.closeSync(directory);
    }
  }

  read(blob) {
    if (!Buffer.isBuffer(blob)) return null;
    try {
      return fs.readFileSync(path.join(this.#root, nameOf(blob)), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  list() {
    const entries = [];
    for (const name of fs.readdirSync(this.#root)) {
      if (!name.endsWith(suffix)) continue;
      try {
        entries.push(parsePrivate(fs.readFileSync(path.join(this.#root, name), "utf8")));
      } catch {
        // A file that is not a usable key is not listed.
      }
    }
    return entries;
  }

  remove(blob) {
    if (!Buffer.isBuffer(blob)) return false;
    try {
      fs.unlinkSync(path.join(this.#root, nameOf(blob)));
      return true;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
  }
}
