// Launch wiring of GitHub connections whose tokens are in the key vault.
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { physicalPath } from "../ssh/ssh-root.js";

// sun_path is 104 bytes on macOS and 108 on Linux; the SSH agent sockets keep 100.
const maxSocketPath = 100;

const hashOf = (value, length) =>
  createHash("sha256").update(value).digest("hex").slice(0, length);

/**
 * Where the gh door of `holder` listens (gh's `http_unix_socket`):
 * ~/.agentpier-gh/<hash8 of the physical data dir>/<hash16 of holder>.sock, or
 * /tmp/agentpier-gh-<uid>-<hash20 of the physical data dir>/<hash16>.sock when the
 * first is longer than 100 bytes. The broker makes the folders (0700).
 */
export function ghSocketLocation(dataDir, holder, { home = os.homedir() } = {}) {
  const data = physicalPath(path.resolve(dataDir));
  const name = `${hashOf(String(holder), 16)}.sock`;
  if (typeof home === "string" && path.isAbsolute(home)) {
    const socketPath = path.join(
      path.resolve(home),
      ".agentpier-gh",
      hashOf(data, 8),
      name,
    );
    if (Buffer.byteLength(socketPath) <= maxSocketPath) return socketPath;
  }
  return `/tmp/agentpier-gh-${process.getuid?.() ?? "user"}-${hashOf(data, 20)}/${name}`;
}
