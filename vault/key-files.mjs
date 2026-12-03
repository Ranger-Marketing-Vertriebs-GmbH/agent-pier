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
// What one instance may hold. A listing answers string(blob) + string("") per key after
// a 9-byte header (frame length, type, count), and must stay under the 256 KiB reply
// limit of the vault and of the server's client. A new key is refused when the instance
// would then hold more than 1000 keys or its listing would exceed 200 KiB: 1000 Ed25519
// keys (59 bytes each) list in about 58 KiB, while RSA-16384 keys (2,079 bytes each, the
// largest RSA size taken) fill 200 KiB after 98.
export const maxKeys = 1000;
export const maxListingBytes = 200 * 1024;
const listingHeaderBytes = 9;
const listingEntryBytes = (blob) => 4 + blob.length + 4;
// An Ed25519 blob: string("ssh-ed25519") + string(32 bytes).
const ed25519BlobBytes = 4 + 11 + 4 + 32;
// OpenSSH refuses larger RSA keys too; signing with one would also hold the daemon.
export const maxRsaBits = 16384;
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

// The modulus size of an ssh-rsa blob: string type, mpint e, mpint n.
function rsaBits(blob) {
  let at = 0;
  let value;
  for (let field = 0; field < 3; field++) {
    const length = blob.readUInt32BE(at);
    value = blob.subarray(at + 4, at + 4 + length);
    at += 4 + length;
  }
  let first = 0;
  while (first < value.length && value[first] === 0) first++;
  if (first === value.length) return 0;
  return (value.length - first - 1) * 8 + (32 - Math.clz32(value[first]));
}

function assertSupportedSize({ blob, publicKey }) {
  if (publicKey.startsWith("ssh-rsa ") && rsaBits(blob) > maxRsaBits)
    throw Object.assign(new Error("The RSA key is larger than the vault accepts"), {
      code: "VAULT_KEY_TOO_LARGE",
    });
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

  #maxListingBytes;

  // File name → { stamp, entry }: each key file is parsed once until it changes, so a
  // listing of many keys costs a directory read and a stat per file.
  #parsed = new Map();

  constructor({
    root,
    maxKeys: most = maxKeys,
    maxListingBytes: largest = maxListingBytes,
  }) {
    this.#root = root;
    this.#maxKeys = most;
    this.#maxListingBytes = largest;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
  }

  get root() {
    return this.#root;
  }

  // Stores the key unless a usable file of the same key is there already: a truncated or
  // otherwise broken file (a power loss before its data reached the disk) is replaced.
  // Callers delete their own copy on the strength of this write, so it is durable.
  // A new key the instance has no room for is refused (VAULT_KEY_LIMIT), an RSA key
  // above maxRsaBits before any signing (VAULT_KEY_TOO_LARGE). Synchronous from the
  // room check to the write, so concurrent requests of one instance cannot both pass.
  put(keyText) {
    const parsed = parsePrivate(keyText);
    assertSupportedSize(parsed);
    assertMatchingHalves(keyText);
    const { blob, publicKey } = parsed;
    const target = path.join(this.#root, nameOf(blob));
    if (!this.#holds(target, blob)) {
      if (!fs.existsSync(target)) this.assertRoom(blob.length);
      this.#write(target, keyText);
    }
    return { blob, publicKey };
  }

  /**
   * Throws VAULT_KEY_LIMIT when one more key with a public blob of `blobBytes` bytes
   * (an Ed25519 key by default) would exceed the key count or the listing size.
   */
  assertRoom(blobBytes = ed25519BlobBytes) {
    const entries = this.list();
    const listing = entries.reduce(
      (sum, { blob }) => sum + listingEntryBytes(blob),
      listingHeaderBytes,
    );
    if (
      entries.length + 1 > this.#maxKeys ||
      listing + 4 + blobBytes + 4 > this.#maxListingBytes
    )
      throw limit();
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
    const seen = new Set();
    for (const name of fs.readdirSync(this.#root)) {
      if (!name.endsWith(suffix)) continue;
      seen.add(name);
      const entry = this.#entry(name);
      if (entry) entries.push(entry);
    }
    for (const name of this.#parsed.keys())
      if (!seen.has(name)) this.#parsed.delete(name);
    return entries;
  }

  // A file that is not a usable key is not listed.
  #entry(name) {
    const file = path.join(this.#root, name);
    let stamp;
    try {
      const stat = fs.statSync(file);
      stamp = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`;
    } catch {
      this.#parsed.delete(name);
      return null;
    }
    const known = this.#parsed.get(name);
    if (known?.stamp === stamp) return known.entry;
    let entry = null;
    try {
      entry = parsePrivate(fs.readFileSync(file, "utf8"));
    } catch {
      entry = null;
    }
    this.#parsed.set(name, { stamp, entry });
    return entry;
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
