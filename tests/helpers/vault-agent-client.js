import net from "node:net";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { ensureAccessKey } from "../../server/features/ssh/vault-access-key.js";
import {
  ACCESS_EXTENSION,
  accessDigest,
} from "../../server/features/ssh/vault-access-wire.js";
import {
  forgetVaultAccess,
  vaultAccessFor,
} from "../../server/features/ssh/vault-access.js";

// Sends frames on one connection and collects every reply frame until it ends.
export function exchange(socket, payloads, { raw } = {}) {
  return new Promise((resolve, reject) => {
    const client = net.connect(socket);
    const reader = new AgentFrameReader({ maxMessage: 1 << 24 });
    const frames = [];
    const chunks = [];
    client.on("error", reject);
    client.on("data", (chunk) => {
      chunks.push(chunk);
      frames.push(...reader.push(chunk));
      if (!raw && frames.length === payloads.length) client.end();
    });
    client.on("close", () => resolve({ frames, bytes: Buffer.concat(chunks) }));
    client.on("connect", () => {
      if (raw) client.write(raw);
      // One write: the frames reach the daemon together, as one read chunk.
      else client.write(Buffer.concat(payloads.map(encodeFrame)));
    });
  });
}

export const extension = (name, ...args) =>
  Buffer.concat([
    Buffer.from([agentMessage.EXTENSION]),
    wireString(name),
    ...args.map(wireString),
  ]);

/** The access frame that opens a keyed connection; callers put it before a request. */
export const accessFrame = (key) => extension(ACCESS_EXTENSION, key);

/**
 * `exchange` on a keyed connection: the access frame goes first and its SUCCESS reply is
 * checked and dropped, so `frames` are the replies to `payloads` (or to `raw`).
 */
export async function keyedExchange(socket, key, payloads, { raw } = {}) {
  const opening = accessFrame(key);
  const { frames, bytes } = raw
    ? await exchange(socket, [], { raw: Buffer.concat([encodeFrame(opening), raw]) })
    : await exchange(socket, [opening, ...payloads]);
  if (frames[0]?.[0] !== agentMessage.SUCCESS)
    throw new Error("The vault did not accept the access key");
  return { frames: frames.slice(1), bytes };
}

/**
 * For a vault served in the test's process: registers the server's VaultAccess of
 * `socket` with a key in `dataDir` (made when missing) and returns that key's digest,
 * which the test passes to the serve function as `accessDigest`.
 */
export function registerAccess(socket, dataDir) {
  forgetVaultAccess(socket);
  vaultAccessFor(socket, { dataDir });
  return accessDigest(ensureAccessKey(dataDir));
}
