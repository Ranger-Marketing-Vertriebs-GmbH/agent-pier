import { readFile, stat } from "node:fs/promises";

/**
 * Session records as last read from their files. A session list reads every stored
 * session, stopped ones included, several times a second while sessions work; most
 * files have not changed since. Before reuse each file's identity is checked (inode,
 * size, modification and change time, in nanoseconds): one stat instead of an open,
 * a read and a close. Any write replaces that identity, whoever writes: the manager's
 * own atomic save (a new inode), a migration, a restore or a test. Each read returns
 * a new object, so callers may change it as they could the parsed file.
 */
export class SessionMetadataCache {
  constructor() {
    this.entries = new Map();
  }
  async read(file) {
    let info;
    try {
      info = await stat(file, { bigint: true });
    } catch (error) {
      this.entries.delete(file);
      throw error;
    }
    const signature = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
    const kept = this.entries.get(file);
    if (kept?.signature === signature) return JSON.parse(kept.text);
    // Read after the stat: a file replaced in between is newer than the signature,
    // which then differs at the next read and reads it again.
    const text = await readFile(file, "utf8");
    this.entries.set(file, { signature, text });
    return JSON.parse(text);
  }
  forget(file) {
    this.entries.delete(file);
  }
}
