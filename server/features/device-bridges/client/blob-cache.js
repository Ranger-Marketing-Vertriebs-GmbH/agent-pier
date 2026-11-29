import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../protocol/frames.js";

/*
 * The files AgentPier sends a device bridge (an APK to install, a file to push,
 * the overview helper, scrcpy's server), kept by their SHA-256 in `<cache>/blobs`:
 * AgentPier asks `blob.has` first and uploads only what is missing, so the helper
 * and a rebuilt APK of the same bytes cross the link once.
 *
 * - A blob is written to a temporary file of its own, checked against its size and
 *   hash, and only then renamed into place (DEVICE_BRIDGE_BLOB_INVALID otherwise).
 * - At most `capBytes` (1 GiB) are kept, the least recently used go first; a blob
 *   unused for `maxAgeMs` (7 days) goes at the start.
 * - Every file is the owner's only (0600 in a 0700 folder).
 */
export const BLOB_CAP_BYTES = 2 ** 30;
export const BLOB_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
/** The largest single upload: an APK of half a gigabyte. */
export const BLOB_MAX_BYTES = 512 * 2 ** 20;
const SHA = /^[0-9a-f]{64}$/;

export class BlobCache {
  constructor({
    dir,
    capBytes = BLOB_CAP_BYTES,
    maxAgeMs = BLOB_MAX_AGE_MS,
    now = Date.now,
  }) {
    Object.assign(this, { dir, capBytes, maxAgeMs, now });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    // Leftovers of uploads a stopped bridge did not finish.
    for (const name of fs.readdirSync(dir))
      if (name.startsWith(".")) fs.rmSync(path.join(dir, name), { force: true });
    this.prune({ old: true });
  }

  path(sha256) {
    if (!SHA.test(sha256)) throw bridgeError("DEVICE_BRIDGE_BLOB_INVALID");
    return path.join(this.dir, sha256);
  }

  /** Whether blob `sha256` is here; a hit counts as a use. */
  has(sha256) {
    if (!SHA.test(sha256)) return false;
    const file = path.join(this.dir, sha256);
    try {
      const at = new Date(this.now());
      fs.utimesSync(file, at, at);
      return true;
    } catch {
      return false;
    }
  }

  /** Writes `size` bytes from `readable` as blob `sha256`; rejects on anything else. */
  async write(sha256, size, readable) {
    if (
      !SHA.test(sha256) ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > BLOB_MAX_BYTES
    )
      throw bridgeError("DEVICE_BRIDGE_BLOB_INVALID");
    const temp = path.join(this.dir, `.${sha256}.${randomBytes(4).toString("hex")}`);
    const out = fs.openSync(temp, "wx", 0o600);
    const hash = createHash("sha256");
    let received = 0;
    try {
      // Not destroyed at the end: Node 26 destroys what a `for await` read to its
      // end, and a channel's stream that is destroyed closes the channel without
      // a code, ahead of the upload's answer.
      const chunks = readable.iterator?.({ destroyOnReturn: false }) ?? readable;
      for await (const chunk of chunks) {
        received += chunk.length;
        if (received > size) throw bridgeError("DEVICE_BRIDGE_BLOB_INVALID");
        hash.update(chunk);
        fs.writeSync(out, chunk);
      }
      fs.fsyncSync(out);
    } catch (error) {
      fs.closeSync(out);
      fs.rmSync(temp, { force: true });
      if (["ENOSPC", "EDQUOT"].includes(error?.code))
        throw bridgeError("DEVICE_BRIDGE_DISK_FULL");
      throw error;
    }
    fs.closeSync(out);
    if (received !== size || hash.digest("hex") !== sha256) {
      fs.rmSync(temp, { force: true });
      throw bridgeError("DEVICE_BRIDGE_BLOB_INVALID");
    }
    fs.renameSync(temp, path.join(this.dir, sha256));
    this.prune({ keep: sha256 });
  }

  /** Keeps the cache within its cap (and, with `old`, drops blobs past their age). */
  prune({ keep = null, old = false } = {}) {
    let entries = [];
    for (const name of fs.readdirSync(this.dir)) {
      if (!SHA.test(name)) continue;
      try {
        const stat = fs.statSync(path.join(this.dir, name));
        entries.push({ name, size: stat.size, at: stat.mtimeMs });
      } catch {}
    }
    const remove = (entry) => fs.rmSync(path.join(this.dir, entry.name), { force: true });
    if (old) {
      const limit = this.now() - this.maxAgeMs;
      for (const entry of entries.filter((item) => item.at < limit)) remove(entry);
      entries = entries.filter((item) => item.at >= limit);
    }
    entries.sort((a, b) => a.at - b.at);
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    for (const entry of entries) {
      if (total <= this.capBytes) break;
      if (entry.name === keep) continue;
      remove(entry);
      total -= entry.size;
    }
  }
}
