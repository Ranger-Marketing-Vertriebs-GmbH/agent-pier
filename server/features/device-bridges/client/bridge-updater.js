import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { bridgeError } from "../protocol/frames.js";
import { readConfig, readJson, writeJson } from "./bridge-home.js";
import {
  checkNodeOffer,
  dropOldNode,
  hasOwnNode,
  prepareNode,
  swapNode,
} from "./bridge-node.js";

/*
 * The device bridge updates itself when AgentPier asks (`{ t: "update", hash, url }`,
 * bridge-hub.js), and keeps the launcher's rules (launcher/launcher.mjs):
 *
 * - It fetches the bundle from its paired URL only (the path the request names,
 *   on the same origin, http or https as paired), with its token, no redirects
 *   (a 3xx is a failure) and at most 4 MiB.
 * - The bytes must have the announced SHA-256 and pass `node --check` (as an ES
 *   module), before anything is written.
 * - The swap: `<file>.new` written and fsynced, the running file copied to
 *   `<file>.old` and fsynced, update.json set to `{ state: "probation", hash,
 *   previous, since }`, then `.new` renamed over the file. A step that fails before
 *   the rename leaves the file and update.json as they were. A version still on
 *   probation is not replaced unless forced, so `.old` stays the good one.
 * - AgentPier's own offer is refused while a channel to a phone is open
 *   (DEVICE_BRIDGE_UPDATE_IN_USE, offered again later); the owner's is not.
 * - The bridge then ends its link and exits 75; the launcher starts the new file.
 *   Until it has held a welcomed link for `probationMs` (60 s) it is on probation:
 *   an exit other than 0 or 75 rolls it back and update.json names it `failed`,
 *   a hash that is never tried again. After that minute update.json says `ok`.
 *
 * - A request may name the pinned Node too (`node: { version, url, sha256 }`,
 *   bridge-node.js). A bridge with its own Node on another version fetches,
 *   verifies, unpacks and tries it before the swap, and swaps it together with the
 *   bundle under one probation (update.json `node: { version, previous }`): a
 *   failure in probation rolls back both, and update.json names what failed
 *   (`failed`, `failedNode`). A request whose bundle is current updates Node alone.
 *   What failed here before is skipped unless forced.
 *
 * Refusals are DEVICE_BRIDGE_UPDATE_* codes, which the request answers with.
 */
export const MAX_BUNDLE_BYTES = 4 * 1024 * 1024;
export const PROBATION_MS = 60_000;
const FETCH_TIMEOUT_MS = 120_000;
const CHECK_TIMEOUT_MS = 30_000;

const refuse = (code, detail) => bridgeError(`DEVICE_BRIDGE_UPDATE_${code}`, detail);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const HASH = /^[0-9a-f]{64}$/;

/** The SHA-256 of `file`, or null when it cannot be read. */
export function fileHash(file) {
  try {
    return sha256(fs.readFileSync(file));
  } catch {
    return null;
  }
}

/**
 * How long a new version stays on probation. A separate home (tests, measurements)
 * may shorten it with AGENTPIER_DEVICE_BRIDGE_PROBATION_MS (1 s at least).
 */
export function probationMs(env = process.env) {
  const asked = Number(env.AGENTPIER_DEVICE_BRIDGE_PROBATION_MS);
  return env.AGENTPIER_DEVICE_BRIDGE_HOME && Number.isFinite(asked) && asked >= 1000
    ? Math.min(asked, PROBATION_MS)
    : PROBATION_MS;
}

/**
 * What update.json remembers whatever its state says (launcher.mjs keeps the same
 * rule): the hash and the Node version that failed here (`failed`, `failedNode`)
 * and the Node that could not be prepared here (`nodeRefused: { version, code }`),
 * each until it is what runs (`hash`, `node`). So an unrelated update, and its
 * passed probation, never bring a failed version back.
 */
export function remembered(state, { hash, node } = {}) {
  const kept = {};
  if (typeof state?.failed === "string" && state.failed !== hash)
    kept.failed = state.failed;
  if (typeof state?.failedNode === "string" && state.failedNode !== node)
    kept.failedNode = state.failedNode;
  const refused = state?.nodeRefused;
  if (typeof refused?.version === "string" && refused.version !== node)
    kept.nodeRefused = { version: refused.version, code: String(refused.code ?? "") };
  return kept;
}

/**
 * Notes that the running version `hash` passed its probation (update.json `ok`);
 * the Node kept for a rollback goes.
 */
export function passProbation(home, hash) {
  const state = readJson(home.update);
  if (state?.state !== "probation" || !hash || state.hash !== hash) return false;
  writeJson(home.update, {
    state: "ok",
    hash,
    ...remembered(state, { hash, node: state.node?.version }),
  });
  dropOldNode(home);
  return true;
}

/** Whether the running version `hash` is on probation. */
export function onProbation(home, hash) {
  const state = readJson(home.update);
  return state?.state === "probation" && !!hash && state.hash === hash;
}

// The bundle at `route` on the paired origin `base`, as bytes of at most `limit`.
async function download(fetchImpl, base, route, token, limit) {
  let target;
  try {
    target = new URL(route, base);
  } catch {
    throw refuse("URL", "not an address");
  }
  if (target.origin !== new URL(base).origin || !target.pathname.startsWith("/bridge/"))
    throw refuse("URL", "not the paired address");
  let response;
  try {
    response = await fetchImpl(target, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw refuse("DOWNLOAD", error?.cause?.code || error?.name || "error");
  }
  if (response.status !== 200 || response.type === "opaqueredirect") {
    await response.body?.cancel().catch(() => {});
    throw refuse("DOWNLOAD", `HTTP ${response.status}`);
  }
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > limit) {
    await response.body?.cancel().catch(() => {});
    throw refuse("TOO_LARGE");
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > limit) throw refuse("TOO_LARGE");
      chunks.push(chunk);
    }
  } catch (error) {
    if (error?.code === "DEVICE_BRIDGE_UPDATE_TOO_LARGE") throw error;
    throw refuse("DOWNLOAD", error?.cause?.code || error?.name || "error");
  }
  return Buffer.concat(chunks);
}

// `node --check` on the bytes as an ES module. They go in on stdin: Node checks a
// file by its extension, and `.new` is none it knows.
function syntaxCheck(node, bytes) {
  return new Promise((resolve, reject) => {
    const child = spawn(node, ["--input-type=module", "--check"], {
      stdio: ["pipe", "ignore", "ignore"],
      timeout: CHECK_TIMEOUT_MS,
    });
    child.once("error", reject);
    child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error("check"))));
    child.stdin.on("error", () => {});
    child.stdin.end(bytes);
  });
}

function fsyncFile(file) {
  const fd = fs.openSync(file, "r");
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function fsyncDir(dir) {
  try {
    fsyncFile(dir);
  } catch {
    // Not every file system lets a folder be synced; the rename is atomic anyway.
  }
}

/**
 * Updates the running bundle `self` (whose hash is `running`) to `hash`, fetched
 * from `route` on the paired `config.url`, and the bridge's own Node (running
 * `nodeVersion`) to `node` when the request names another one. Resolves "applied"
 * (swapped, on probation), or "restart" when the files there already are that
 * version (install.sh ran meanwhile). Throws a DEVICE_BRIDGE_UPDATE_* refusal;
 * nothing is swapped then. An update the owner asked for by hand (`manual`: the
 * `update` command, or AgentPier's owner route) also runs with auto-update off;
 * `force` tries a hash or Node again that failed here. A Node that cannot be
 * prepared (DEVICE_BRIDGE_UPDATE_NODE_*) is noted as `nodeRefused` and left out:
 * the bundle is swapped alone, or, with no bundle due, the refusal is thrown.
 * `beforeSwap()` runs right before the swap and may still refuse.
 */
export async function applyUpdate({
  home,
  config,
  hash,
  route,
  self,
  running,
  manual = false,
  force = false,
  node: offer = null,
  nodeVersion = process.versions.node,
  platform = `${process.platform}-${process.arch}`,
  fetch: fetchImpl = globalThis.fetch,
  limit = MAX_BUNDLE_BYTES,
  check = (bytes) => syntaxCheck(process.execPath, bytes),
  prepare = prepareNode,
  beforeSwap = () => {},
}) {
  if (typeof hash !== "string" || !HASH.test(hash)) throw refuse("HASH_INVALID");
  if (!self || !running) throw refuse("DEVELOPMENT", "a development build");
  // What the owner said last counts: `autoupdate off` while the bridge runs.
  const latest = readConfig(home) ?? config;
  const before = readJson(home.update);
  const failed = remembered(before, { hash: running, node: nodeVersion });
  let bundleDue = hash !== running;
  let nodeDue = !!offer && hasOwnNode(home) && offer?.version !== nodeVersion;
  const nodeOffer = nodeDue ? checkNodeOffer(offer, platform) : null;
  // What failed or was refused here before is left out, unless forced.
  const nodeFailed =
    nodeDue &&
    (failed.failedNode === nodeOffer.version ||
      failed.nodeRefused?.version === nodeOffer.version);
  const skipped = !force && ((bundleDue && failed.failed === hash) || nodeFailed);
  if (!force && failed.failed === hash) bundleDue = false;
  if (!force && nodeFailed) nodeDue = false;
  if (!bundleDue && !nodeDue) throw refuse(skipped ? "FAILED_BEFORE" : "CURRENT");
  if (latest.autoUpdate === false && !manual) throw refuse("OFF");
  // A swap now would copy the version on trial over the known-good `.old`.
  if (before?.state === "probation" && before.hash === running && !force)
    throw refuse("PROBATION");
  if (!nodeDue && fileHash(self) === hash) return "restart";
  let bytes = null;
  if (bundleDue) {
    bytes = await download(fetchImpl, config.url, route, config.token, limit);
    if (sha256(bytes) !== hash) throw refuse("HASH_MISMATCH");
    try {
      await check(bytes);
    } catch {
      throw refuse("INVALID", "node --check failed");
    }
  }
  let prepared = null;
  let nodeRefused = null;
  if (nodeDue)
    try {
      prepared = await prepare({ home, offer: nodeOffer, fetch: fetchImpl });
    } catch (error) {
      if (!/^DEVICE_BRIDGE_UPDATE_NODE_/.test(error?.code ?? "")) throw error;
      // This Node does not come here (too new for the system, nodejs.org blocked):
      // noted, so it is not offered or fetched again until the pin changes.
      nodeRefused = { version: nodeOffer.version, code: error.code };
      if (!bundleDue) {
        writeJson(home.update, { ...(before ?? {}), nodeRefused });
        throw error;
      }
    }
  // What is remembered goes on, but not what this update tries again (forced).
  const memory = {
    ...remembered(before, {
      hash: bundleDue ? hash : running,
      node: prepared ? nodeOffer.version : nodeVersion,
    }),
    ...(nodeRefused && { nodeRefused }),
  };
  try {
    beforeSwap();
    swap({
      memory,
      home,
      self,
      hash: bundleDue ? hash : running,
      running,
      bytes,
      before,
      prepared,
      nodeVersion,
      nodeOffer,
    });
  } finally {
    prepared?.cleanup();
  }
  return "applied";
}

// The swap of the checked `bytes` (null: the bundle stays) and the `prepared` Node
// (null: Node stays) under one probation.
function swap({
  memory,
  home,
  self,
  hash,
  running,
  bytes,
  before,
  prepared,
  nodeVersion,
  nodeOffer,
}) {
  const fresh = `${self}.new`;
  const old = `${self}.old`;
  let swapped = false;
  try {
    // A node.old left from before would be taken for this update's rollback copy.
    if (prepared) dropOldNode(home);
    if (bytes) {
      fs.rmSync(fresh, { force: true });
      const mode = fs.statSync(self).mode & 0o777;
      const fd = fs.openSync(fresh, "wx", mode);
      try {
        // The same mode as the file it replaces, whatever the umask says.
        fs.fchmodSync(fd, mode);
        fs.writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.copyFileSync(self, old);
      fsyncFile(old);
    }
    writeJson(home.update, {
      state: "probation",
      hash,
      previous: running,
      since: Date.now(),
      ...memory,
      ...(prepared && { node: { version: nodeOffer.version, previous: nodeVersion } }),
    });
    fsyncDir(path.dirname(home.update));
    try {
      if (bytes) fs.renameSync(fresh, self);
      swapped = !!bytes;
      if (prepared) swapNode(home, prepared.file);
      swapped = true;
    } catch (error) {
      // The probation would name what never came: put update.json back, or keep it
      // for the bundle alone when only Node could not be swapped.
      try {
        if (swapped)
          writeJson(home.update, {
            state: "probation",
            hash,
            previous: running,
            since: Date.now(),
            ...memory,
          });
        else if (before) writeJson(home.update, before);
        else fs.rmSync(home.update, { force: true });
      } catch {}
      dropOldNode(home);
      if (!swapped) throw error;
    }
    fsyncDir(path.dirname(self));
  } catch (error) {
    if (!swapped) fs.rmSync(fresh, { force: true });
    if (/^DEVICE_BRIDGE_UPDATE_/.test(error?.code ?? "")) throw error;
    throw refuse("SWAP", error?.code || "error");
  }
  return "applied";
}

/**
 * The bridge's handlers for self-update on its link (bridge-link.js): the `update`
 * request, and the probation timer after each welcome. `restart(link)` is called once
 * the new version is in place (main.js: a process-wide restart, so a link that
 * dropped during the download does not keep the old version running); the process
 * then exits 75.
 */
export function updateHandlers({
  home,
  self,
  running,
  fetch,
  timers = globalThis,
  probation = PROBATION_MS,
  log,
  apply = applyUpdate,
  restart = (link) => link.finish("updated"),
}) {
  let busy = false;
  return {
    async update(message, link) {
      if (busy) throw refuse("BUSY");
      // AgentPier's own offer waits while a phone is in use; the owner's does not.
      if (message.manual !== true && link.mux?.openChannels > 0) throw refuse("IN_USE");
      busy = true;
      try {
        const outcome = await apply({
          home,
          config: link.config,
          hash: message.hash,
          route: message.url,
          self,
          running,
          manual: message.manual === true,
          force: message.force === true,
          node: message.node ?? null,
          fetch,
          // A phone taken into use during the download holds AgentPier's offer.
          beforeSwap: () => {
            if (message.manual !== true && link.mux?.openChannels > 0)
              throw refuse("IN_USE");
          },
        });
        const withNode =
          typeof message.node?.version === "string" &&
          message.node.version !== process.versions.node
            ? ` with Node ${message.node.version}`
            : "";
        log(
          outcome === "restart"
            ? `Version ${message.hash.slice(0, 12)} is installed already; restarting on it.`
            : `Updated to ${message.hash.slice(0, 12)}${withNode}; restarting.`,
        );
        // After the answer went out; whether or not that link still stands.
        setImmediate(() => restart(link));
        return {};
      } catch (error) {
        log(
          `Update to ${String(message.hash).slice(0, 12)} refused (${error?.code || "error"}).`,
        );
        throw error;
      } finally {
        busy = false;
      }
    },
    welcomed(link) {
      if (!onProbation(home, running)) return;
      const timer = timers.setTimeout(() => {
        try {
          if (passProbation(home, running))
            log(`Version ${running.slice(0, 12)} passed its probation.`);
        } catch (error) {
          log(`Could not note the passed probation (${error?.code || "error"}).`);
        }
      }, probation);
      link.ended.then(() => timers.clearTimeout(timer));
    },
  };
}
