import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { servedHash, servedNode } from "./bridge-api.js";
import {
  BRIDGE_COMMAND,
  BUNDLE_FILE,
  readConfig,
  readJson,
  runningCopy,
  writeJson,
} from "./bridge-home.js";
import { applyUpdate } from "./bridge-updater.js";
import { hasOwnNode } from "./bridge-node.js";

/*
 * `agentpier-device-bridge update [--check] [--now] [--force]`: the owner updates
 * the bridge by hand, auto-update on or off, under the rules of a self-update
 * (bridge-updater.js: the same fetch, checks, swap, probation and rollback).
 *
 * - It asks AgentPier which version it serves this computer (a HEAD of the bundle,
 *   X-AgentPier-Bridge-Hash) and, for a bridge with its own Node, which Node it
 *   pins (`/bridge/node.json`). `--check` only says whether either is another one.
 * - A hash or Node that failed here and was rolled back is refused unless `--force`.
 * - While the bridge runs for this home (the pid in state.json, checked with `ps`
 *   to be a `start` of this bundle), the running bridge does the update: the
 *   command writes update-request.json and sends it SIGUSR2; the bridge answers in
 *   the same file and restarts on the new version (exit 75). It refuses while a
 *   channel to a phone is open, unless `--now`, and while it is not connected.
 * - Otherwise the command swaps the file itself; an autostarted bridge is then
 *   restarted, a manually started one starts on it next time.
 */
export const BUNDLE_ROUTE = `/bridge/${BUNDLE_FILE}`;
const WAIT_MS = 180_000;
const short = (hash) => hash.slice(0, 12);

const REFUSALS = {
  DEVICE_BRIDGE_UPDATE_IN_USE:
    "A phone of this computer is in use. Run the command again with --now to update anyway.",
  DEVICE_BRIDGE_UPDATE_OFFLINE:
    "The bridge is not connected to AgentPier right now. Try again once it is.",
  DEVICE_BRIDGE_UPDATE_FAILED_BEFORE:
    "This version failed here before and was rolled back. Run the command again with --force to try it anyway.",
  DEVICE_BRIDGE_UPDATE_PROBATION:
    "The last update is still on trial. Try again in a minute, or with --force to replace it now.",
  DEVICE_BRIDGE_UPDATE_HASH_MISMATCH:
    "The download did not match the version AgentPier named. Nothing was changed.",
  DEVICE_BRIDGE_UPDATE_TOO_LARGE: "The download was too large. Nothing was changed.",
  DEVICE_BRIDGE_UPDATE_INVALID:
    "The download is not a valid bridge program. Nothing was changed.",
};
const refusal = (code) =>
  REFUSALS[code] ?? `The update was refused (${code || "error"}). Nothing was changed.`;

/** Runs the command; `running` is the hash of the installed file, null in development. */
export async function updateCommand(c, flags, { running, paired }) {
  const config = readConfig(c.home);
  if (!paired(config)) {
    c.err(`Not paired. Run: ${BRIDGE_COMMAND} pair <code>\n`);
    return 1;
  }
  if (!running) {
    c.err("This is a development build; it does not update itself.\n");
    return 1;
  }
  const served = await servedHash(c.fetch, config.url, config.token);
  if (!served.hash) {
    c.err(
      `Could not ask AgentPier at ${config.url} for its version (${served.cause ?? `HTTP ${served.status}`}).\n`,
    );
    return 1;
  }
  const { hash } = served;
  // What runs counts: a running bridge says its version and Node in state.json; the
  // files here may differ from them.
  const pid = runningBridge(c);
  const told = pid ? readJson(c.home.state) : null;
  const current =
    typeof told?.hash === "string" && /^[0-9a-f]{64}$/.test(told.hash)
      ? told.hash
      : running;
  const runningNode = typeof told?.node === "string" ? told.node : process.versions.node;
  const node = await nodeOffer(c, runningNode);
  if (hash === current && !node) {
    c.out(`Up to date (${short(current)}).\n`);
    return 0;
  }
  const state = readJson(c.home.update);
  // What failed or was refused here is remembered whatever the state says now.
  const failed =
    !!state &&
    (hash === current || state.failed === hash) &&
    (!node ||
      state.failedNode === node.version ||
      state.nodeRefused?.version === node.version);
  if (flags.check) {
    if (hash !== current)
      c.out(`Update available: ${short(hash)} (this computer runs ${short(current)}).\n`);
    if (node)
      c.out(`Node.js ${node.version} available (this computer runs ${runningNode}).\n`);
    if (failed) c.out(`${REFUSALS.DEVICE_BRIDGE_UPDATE_FAILED_BEFORE}\n`);
    return 0;
  }
  if (failed && !flags.force) {
    c.err(`${REFUSALS.DEVICE_BRIDGE_UPDATE_FAILED_BEFORE}\n`);
    return 1;
  }
  if (pid)
    return askRunning(c, pid, {
      hash,
      ...(node && { node }),
      now: !!flags.now,
      force: !!flags.force,
    });
  let outcome;
  try {
    outcome = await applyUpdate({
      home: c.home,
      config,
      hash,
      route: BUNDLE_ROUTE,
      self: c.self,
      running,
      manual: true,
      force: !!flags.force,
      node,
      fetch: c.fetch,
    });
  } catch (error) {
    c.err(`${refusal(error?.code)}\n`);
    return 1;
  }
  const done =
    outcome === "restart"
      ? `Version ${short(hash)} is installed already`
      : `Updated to ${short(hash)}${node ? ` with Node.js ${node.version}` : ""}`;
  if (c.autostart.status() === "on") {
    try {
      await c.autostart.restart();
      c.out(`${done}; the bridge restarts on it.\n`);
      return 0;
    } catch {}
  }
  c.out(`${done}. Start the bridge with: ${BRIDGE_COMMAND} start\n`);
  return 0;
}

// The pinned Node for this computer when the bridge has its own and runs another
// version (`{ version, url, sha256 }`), or null.
async function nodeOffer(c, runningNode) {
  if (!hasOwnNode(c.home)) return null;
  const pin = await servedNode(c.fetch, readConfig(c.home).url);
  const archive = pin?.archives?.[`${c.platform}-${c.arch ?? process.arch}`];
  if (!archive || pin.version === runningNode) return null;
  return { version: pin.version, url: archive.url, sha256: archive.sha256 };
}

/**
 * Whether process `pid` is a bridge running `start` from the file `self`: a pid in
 * state.json may belong to another program by now (the bridge died without
 * clearing it, and the system reused the number), which must never be signalled.
 */
export function isBridgeProcess(pid, self, run = execFileSync) {
  if (!self) return false;
  try {
    const command = run("ps", ["-o", "command=", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 5000,
    });
    return command.includes(self) && /\sstart(\s|$)/.test(command.trim());
  } catch {
    return false;
  }
}

/** The pid of this home's running bridge, or null. */
export function runningBridge(c) {
  const pid = runningCopy(c.home);
  return pid && (c.isBridgeProcess ?? isBridgeProcess)(pid, c.self) ? pid : null;
}

// Hands the update to the running bridge `pid` and waits for its answer.
async function askRunning(c, pid, request) {
  const wait = c.updateWaitMs ?? WAIT_MS;
  const open = readJson(c.home.updateRequest);
  if (open && !open.result && Number.isFinite(open.at) && Date.now() - open.at < wait) {
    c.err("Another update is under way. Wait for it to finish.\n");
    return 1;
  }
  const id = randomBytes(8).toString("hex");
  writeJson(c.home.updateRequest, { id, at: Date.now(), ...request });
  try {
    (c.kill ?? process.kill)(pid, "SIGUSR2");
  } catch (error) {
    c.err(`Could not reach the running bridge (${error?.code || "error"}).\n`);
    return 1;
  }
  c.out(
    `Asked the running bridge (process ${pid}) to update to ${short(request.hash)}…\n`,
  );
  const deadline = Date.now() + wait;
  while (Date.now() < deadline) {
    const answer = readJson(c.home.updateRequest);
    if (answer?.id === id && answer.result) {
      if (answer.result.ok) {
        const withNode = request.node ? ` with Node.js ${request.node.version}` : "";
        c.out(
          `Updated to ${short(request.hash)}${withNode}; the bridge restarts on it.\n`,
        );
        return 0;
      }
      c.err(`${refusal(answer.result.code)}\n`);
      return 1;
    }
    await new Promise((resolve) => c.timers.setTimeout(resolve, 250));
  }
  c.err("The running bridge did not answer. See its log.\n");
  return 1;
}

/**
 * The running bridge's side: `listen(handler)` calls `handler` on each request
 * (SIGUSR2, cli.js). `link()` is the welcomed link or null; `update(message, link)`
 * the self-update handler (bridge-updater.js).
 */
export function serveUpdateRequests({ home, listen, link, update, log }) {
  let working = false;
  return listen(async () => {
    const request = readJson(home.updateRequest);
    if (typeof request?.id !== "string" || request.result || working) return;
    const answer = (result) => {
      try {
        writeJson(home.updateRequest, { ...request, result });
      } catch (error) {
        log(`Could not answer the update request (${error?.code || "error"}).`);
      }
    };
    const current = link();
    if (!current) return answer({ ok: false, code: "DEVICE_BRIDGE_UPDATE_OFFLINE" });
    if (current.mux.openChannels > 0 && request.now !== true)
      return answer({ ok: false, code: "DEVICE_BRIDGE_UPDATE_IN_USE" });
    working = true;
    try {
      await update(
        {
          hash: request.hash,
          url: BUNDLE_ROUTE,
          ...(request.node && { node: request.node }),
          manual: true,
          force: request.force === true,
        },
        current,
      );
      answer({ ok: true });
    } catch (error) {
      answer({ ok: false, code: error?.code || "DEVICE_BRIDGE_UPDATE_REFUSED" });
    } finally {
      working = false;
    }
  });
}
