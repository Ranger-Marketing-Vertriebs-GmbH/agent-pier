import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../protocol/frames.js";

/*
 * The bridge's own Node: node/bin/node in its install folder (`home.node`), the
 * official build install.sh downloaded from nodejs.org. AgentPier pins its version
 * and the SHA-256 of each archive (server bridge-node.js); a self-update brings the
 * pinned one with the same rules as the bundle (bridge-updater.js):
 *
 * - `prepareNode` fetches the archive the update names (https, or http on loopback
 *   only; redirects are followed, the bytes must have the named SHA-256 anyway) to a
 *   temp name in a fresh folder beside the install, at most 160 MiB; refuses a
 *   mismatch before anything is unpacked; unpacks `bin/node` only with tar into that
 *   folder; and runs it, which must print the named version.
 * - `swapNode` makes node.old a hard link to the running Node and renames the new
 *   one over node/bin/node: one atomic rename, and the running processes keep their
 *   file. The launcher rolls back by renaming node.old over it again
 *   (launcher.mjs); a passed probation removes node.old (`dropOldNode`). Nothing else
 *   is kept: one archive is about 50 MB, the Node in it about 150 MB.
 *
 * Refusals are DEVICE_BRIDGE_UPDATE_NODE_* codes. A bridge without its own Node (a
 * development build, or one started by hand on another Node) never updates Node.
 */
export const MAX_NODE_ARCHIVE_BYTES = 160 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 10 * 60_000;
const RUN_TIMEOUT_MS = 30_000;
const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const SHA = /^[0-9a-f]{64}$/;

const refuse = (code, detail) => bridgeError(`DEVICE_BRIDGE_UPDATE_NODE_${code}`, detail);

/** Whether this bridge has its own Node (install.sh put one in its install folder). */
export function hasOwnNode(home) {
  try {
    return fs.statSync(home.node).isFile();
  } catch {
    return false;
  }
}

/** The Node this home's bridge should run on: its own, or the one running now. */
export const nodePath = (home, fallback = process.execPath) =>
  hasOwnNode(home) ? home.node : fallback;

const loopback = (hostname) =>
  hostname === "localhost" || hostname === "[::1]" || hostname === "127.0.0.1";

/**
 * The Node part of an update request, checked: `{ version, url, sha256 }` for an
 * archive of this system (`node-v<version>-<platform>.tar.gz`), or a refusal.
 */
export function checkNodeOffer(node, platform) {
  if (!node || typeof node !== "object") throw refuse("INVALID", "no offer");
  const { version, url, sha256 } = node;
  if (typeof version !== "string" || !VERSION.test(version))
    throw refuse("INVALID", "version");
  if (typeof sha256 !== "string" || !SHA.test(sha256)) throw refuse("INVALID", "sha256");
  let target;
  try {
    target = new URL(url);
  } catch {
    throw refuse("INVALID", "url");
  }
  if (
    !(
      target.protocol === "https:" ||
      (target.protocol === "http:" && loopback(target.hostname))
    ) ||
    target.username ||
    target.password ||
    !target.pathname.endsWith(`/node-v${version}-${platform}.tar.gz`)
  )
    throw refuse("INVALID", "url");
  return { version, url: target.href, sha256, name: `node-v${version}-${platform}` };
}

// Streams `url` into `file`, at most `limit` bytes; answers the bytes' SHA-256.
async function download(fetchImpl, url, file, limit) {
  let response;
  try {
    response = await fetchImpl(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw refuse("DOWNLOAD", error?.cause?.code || error?.name || "error");
  }
  const final = new URL(response.url || url);
  if (
    final.protocol !== "https:" &&
    !(final.protocol === "http:" && loopback(final.hostname))
  ) {
    await response.body?.cancel().catch(() => {});
    throw refuse("DOWNLOAD", "insecure redirect");
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw refuse("DOWNLOAD", `HTTP ${response.status}`);
  }
  const hash = createHash("sha256");
  const fd = fs.openSync(file, "wx", 0o600);
  let size = 0;
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > limit) throw refuse("TOO_LARGE");
      hash.update(chunk);
      fs.writeSync(fd, chunk);
    }
  } catch (error) {
    if (/^DEVICE_BRIDGE_UPDATE_NODE_/.test(error?.code ?? "")) throw error;
    throw refuse("DOWNLOAD", error?.cause?.code || error?.name || "error");
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

const run = (file, args, options) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout: RUN_TIMEOUT_MS, ...options }, (error, stdout) =>
      error ? reject(error) : resolve(String(stdout)),
    ),
  );

/**
 * Fetches, verifies, unpacks and tries the Node of `offer` (checkNodeOffer). Answers
 * `{ file, cleanup() }`: the new node, ready for swapNode, in a temp folder that
 * `cleanup()` removes. Throws a refusal, having removed everything it made.
 */
export async function prepareNode({
  home,
  offer,
  fetch: fetchImpl = globalThis.fetch,
  limit = MAX_NODE_ARCHIVE_BYTES,
  exec = run,
}) {
  fs.mkdirSync(home.install, { recursive: true });
  // A temp folder of an update whose process died meanwhile (one runs at a time).
  for (const name of fs.readdirSync(home.install))
    if (/^\.node-[0-9a-f]{12}$/.test(name))
      fs.rmSync(path.join(home.install, name), { recursive: true, force: true });
  const dir = path.join(home.install, `.node-${randomBytes(6).toString("hex")}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    const archive = path.join(dir, "node.tar.gz");
    if ((await download(fetchImpl, offer.url, archive, limit)) !== offer.sha256)
      throw refuse("HASH_MISMATCH");
    const member = `${offer.name}/bin/node`;
    try {
      await exec("tar", ["-xzf", archive, "-C", dir, member]);
    } catch {
      throw refuse("UNPACK");
    }
    fs.rmSync(archive, { force: true });
    const file = path.join(dir, member);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw refuse("UNPACK", "no bin/node");
    let said = "";
    try {
      said = (await exec(file, ["-p", "process.versions.node"])).trim();
    } catch {}
    if (said !== offer.version) throw refuse("BROKEN", "does not run here");
    return { file, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * Puts the prepared node `file` in place of the bridge's own Node, keeping the
 * running one as node.old (a hard link). update.json must name the probation
 * before this runs (bridge-updater.js), so the launcher can roll back.
 */
export function swapNode(home, file) {
  const old = `${home.node}.old`;
  fs.rmSync(old, { force: true });
  fs.linkSync(home.node, old);
  fs.renameSync(file, home.node);
}

/** Removes node.old: the Node it stood behind has passed its probation. */
export function dropOldNode(home) {
  try {
    fs.rmSync(`${home.node}.old`, { force: true });
  } catch {}
}
