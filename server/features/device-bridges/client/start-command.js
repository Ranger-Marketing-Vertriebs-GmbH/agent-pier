import path from "node:path";
import { runLink } from "./bridge-link.js";
import { startAndroid } from "./android.js";
import { BlobCache } from "./blob-cache.js";
import { blobUploads } from "./blob-uploads.js";
import { probationMs, updateHandlers } from "./bridge-updater.js";
import { hasOwnNode } from "./bridge-node.js";
import { startIos } from "./ios/ios.js";
import { iosRouter } from "./ios/ios-router.js";
import { startIphones } from "./ios/iphones.js";
import { EXIT, NOT_PAIRED, ownHash, paired } from "./main.js";
import { isBridgeProcess, serveUpdateRequests } from "./update-command.js";
import {
  BRIDGE_COMMAND,
  checkUrl,
  clearState,
  readConfig,
  readJson,
  rotateLog,
  runningCopy,
} from "./bridge-home.js";

/*
 * `agentpier-device-bridge start` (main.js runs it): the link to AgentPier
 * (bridge-link.js) with what this computer serves on it, phones (android.js), iOS
 * Simulators (ios/ios.js) and real iPhones (ios/iphones.js), and the self-update
 * (bridge-updater.js).
 *
 * - The hello carries both sides' capabilities; each side later tells only its
 *   own (`{ t: "capabilities" }`), which AgentPier merges by key.
 * - Channels go by kind: `ios` to the simulators or the iPhones (ios/ios-router.js
 *   picks by the udid's form, as for the `ios.*` requests), `upload` (and
 *   `blob.has`) to the blob cache all share (blob-uploads.js), so a Mac without adb
 *   still receives apps for its simulators, and the rest to the phones.
 */

// The blob cache and its uploads, or null when the cache folder cannot be made
// (the phones' side then reports its own setup problem).
function sharedBlobs(home, log) {
  try {
    const cache = new BlobCache({ dir: path.join(home.cache, "blobs") });
    return { cache, uploads: blobUploads({ cache, log }) };
  } catch (error) {
    log(`Could not set up the file cache (${error?.code || error?.name || "error"}).`);
    return null;
  }
}

/** What the hello says besides the protocol (bridge-link.js). */
function helloFields(c, config, hash) {
  const update = readJson(c.home.update);
  return {
    hash: hash ?? undefined,
    url: config.url,
    name: config.name,
    // `hostOs` is only a test's: its fake Mac (tests/helpers/fake-bridge.js) says
    // darwin on any system. cli.js never sets it, so a real bridge names its own.
    os: c.hostOs ?? c.platform,
    arch: process.arch,
    node: process.versions.node,
    // A Node of its own (install.sh), which AgentPier keeps at its pin.
    privateNode: hasOwnNode(c.home),
    autoUpdate: config.autoUpdate !== false,
    // What failed or was refused here stays named whatever the state is now.
    update: update
      ? {
          ...(typeof update.state === "string" && { state: update.state }),
          ...(typeof update.failed === "string" && { failedHash: update.failed }),
          ...(typeof update.failedNode === "string" && { failedNode: update.failedNode }),
          ...(typeof update.nodeRefused?.version === "string" && {
            nodeRefused: update.nodeRefused,
          }),
        }
      : undefined,
  };
}

export async function start(c) {
  const config = readConfig(c.home);
  if (!paired(config)) {
    c.out(`${NOT_PAIRED}\n`);
    return EXIT.ok;
  }
  try {
    checkUrl(config.url, { acceptPlainHttp: config.acceptPlainHttp === true });
  } catch {
    c.err(`The paired address ${config.url} is not usable. Pair again.\n`);
    return EXIT.failed;
  }
  // Two copies of one pairing would replace each other's link over and over.
  // A pid in state.json may belong to another program by now (a power loss left
  // it there and the system reused it): only a `start` of this bundle holds back.
  const other = runningCopy(c.home);
  if (other && (c.isBridgeProcess ?? isBridgeProcess)(other, c.self)) {
    c.err(
      `The bridge already runs (process ${other}). Stop it first, or see: ${BRIDGE_COMMAND} status\n`,
    );
    return EXIT.running;
  }
  rotateLog(c.home);
  // A bridge that dies without ending its link leaves no pid that another program
  // may get next (cli.js: at the process's exit).
  c.onExit?.(() => {
    try {
      if (readJson(c.home.state)?.pid === process.pid) clearState(c.home);
    } catch {}
  });
  // The file this process runs does not change while it runs.
  const hash = ownHash(c);
  const log = (line) => c.err(`${new Date().toISOString()} ${line}\n`);
  // A swapped-in update restarts the process, whatever link is current then.
  const restarting = new AbortController();
  const updates = updateHandlers({
    home: c.home,
    self: c.self,
    running: hash,
    fetch: c.fetch,
    timers: c.timers,
    probation: probationMs(c.env),
    log,
    restart: () => restarting.abort(),
  });
  // The files AgentPier sends ahead of an operation, for phones and simulators.
  const blobs = sharedBlobs(c.home, log);
  // Phones: adb, the bridge's own adb server and the channels to them (android.js).
  const android = await (c.startAndroid ?? startAndroid)({
    home: c.home,
    env: c.env,
    config,
    platform: c.platform,
    arch: c.arch ?? process.arch,
    fetch: c.fetch,
    log,
    ...(blobs && { cache: blobs.cache, uploads: blobs.uploads }),
  });
  c.onExit?.(() => android.stopNow());
  // iOS Simulators on a Mac with Xcode (ios/ios.js).
  const ios = await (c.startIos ?? startIos)({
    home: c.home,
    env: c.env,
    platform: c.platform,
    fetch: c.fetch,
    log,
    ...(blobs && { cache: blobs.cache }),
  });
  c.onExit?.(() => ios.stopNow());
  // Real iPhones on a Mac with Xcode (ios/iphones.js), behind the same `ios.*` names.
  const iphones = await (c.startIphones ?? startIphones)({
    home: c.home,
    env: c.env,
    platform: c.platform,
    // The Xcode the simulators' side found: xcodebuild is not asked twice.
    xcode: ios.xcodeBase?.() ?? null,
    fetch: c.fetch,
    log,
    ...(blobs && { cache: blobs.cache }),
  });
  c.onExit?.(() => iphones.stopNow());
  const iosRoutes = iosRouter({ simulators: ios, iphones });
  // The `update` command asks this process through update-request.json.
  let linked = null;
  const unlisten = serveUpdateRequests({
    home: c.home,
    listen: c.onUpdateRequest ?? (() => () => {}),
    link: () => linked,
    update: updates.update,
    log,
  });
  const result = await (c.runLink ?? runLink)({
    home: c.home,
    config,
    autostart: c.autostart,
    hello: (current) => ({
      ...helloFields(c, current, hash),
      capabilities: {
        ...android.capabilities(),
        ...ios.capabilities(),
        ...iphones.capabilities(),
      },
    }),
    handlers: {
      open: (channel, message) => {
        if (channel.kind === "ios") return iosRoutes.open(channel, message);
        if (channel.kind === "upload" && blobs)
          return blobs.uploads.open(channel, message);
        return android.open(channel, message);
      },
      messages: {
        update: updates.update,
        ...android.messages,
        ...iosRoutes.messages,
        ...(blobs && { "blob.has": (message) => blobs.uploads.has(message) }),
      },
    },
    onWelcome: (link) => {
      linked = link;
      link.ended.then(() => linked === link && (linked = null));
      updates.welcomed(link);
      android.welcomed(link);
      ios.welcomed(link)?.catch?.(() => {});
      iphones.welcomed(link)?.catch?.(() => {});
    },
    WebSocketImpl: c.WebSocketImpl,
    fetch: c.fetch,
    timers: c.timers,
    log,
    signal: c.signal,
    restart: restarting.signal,
  });
  unlisten?.();
  await android.stop();
  await ios.stop();
  await iphones.stop();
  return result === "updated" ? EXIT.updated : EXIT.ok;
}
