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
// The most keys one instance holds. A listing answers string(blob) + string("") per key:
// an RSA-16384 blob, the largest key an import of at most 32 KiB can carry, is 2,071
// bytes, so 100 keys need at most 100 × (2,071 + 8) bytes ≈ 203 KiB, under the 256 KiB
// reply limit of the vault and the server's client. Ed25519 keys need 59 bytes each.
export const maxKeys = 100;
const challenge = Buffer.from("agentpier vault key check");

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

function limit() {
  return Object.assign(new Error("The vault holds the most keys it allows"), {
    code: "VAULT_KEY_LIMIT",
  });
}

// The public half an OpenSSH file states is taken from the file, not derived from the
// private half: a signature made with the private half must verify with it, so a file
// is always stored under the public key of the private key it holds.
function assertMatchingHalves(text) {
  const key = utils.parseKey(text);
  const hash = key.type === "ssh-rsa" ? "sha256" : undefined;
  let verified = false;
  try {
    verified = key.verify(challenge, key.sign(challenge, hash), hash) === true;
  } catch {
    verified = false;
  }
  if (!verified) throw unsupported();
}

export function nameOf(blob) {
  return `${createHash("sha256").update(blob).digest("hex")}${suffix}`;
}

export class KeyFiles {
  #root;

  #maxKeys;

  constructor({ root, maxKeys: most = maxKeys }) {
    this.#root = root;
    this.#maxKeys = most;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
  }

  get root() {
    return this.#root;
  }

  // Stores the key unless a usable file of the same key is there already: a truncated or
  // otherwise broken file (a power loss before its data reached the disk) is replaced.
  // Callers delete their own copy on the strength of this write, so it is durable.
  // A new key beyond maxKeys is refused (VAULT_KEY_LIMIT).
  put(keyText) {
    const { blob, publicKey } = parsePrivate(keyText);
    assertMatchingHalves(keyText);
    const target = path.join(this.#root, nameOf(blob));
    if (!this.#holds(target, blob)) {
      if (!fs.existsSync(target)) this.assertRoom();
      this.#write(target, keyText);
    }
    return { blob, publicKey };
  }

  /** Throws VAULT_KEY_LIMIT when the folder already holds maxKeys key files. */
  assertRoom() {
    const count = fs
      .readdirSync(this.#root)
      .filter((name) => name.endsWith(suffix)).length;
    if (count >= this.#maxKeys) throw limit();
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
