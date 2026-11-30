import { bridgeError } from "../../protocol/frames.js";
import { IOS_REQUEST_BUDGET_MS } from "../../protocol/ios-budgets.js";
import { BLOB_MAX_BYTES } from "../blob-cache.js";
import {
  checkBundleId,
  checkCreate,
  checkLast,
  checkLevel,
  checkMaxBytes,
  checkPredicate,
  checkUdid,
  checkUi,
  checkUrl,
  WDA_BUNDLE,
} from "./ios-guards.js";

/*
 * What AgentPier asks a bridge's simulators (simulator-ops.js does it), each
 * checked here first (`checkIos`).
 *
 * Requests (`mux.request`; the answer's fields, or `failed { code, detail }`):
 *
 *   ios.create { name, deviceType, runtime }  -> { udid }
 *   ios.boot { udid }                         -> {}        (waits for booted, 120 s)
 *   ios.shutdown { udid }                     -> {}
 *   ios.erase { udid }                        -> {}        (created only; left shut down)
 *   ios.delete { udid }                       -> {}        (created only)
 *   ios.launch { udid, bundleId }             -> { pid }
 *   ios.terminate { udid, bundleId }          -> { stopped }
 *   ios.openurl { udid, url }                 -> {}
 *   ios.apps { udid, all? }                   -> { apps: [{ bundleId, name, type, executable? }] }
 *   ios.install { udid, blob }                -> { bundleId }
 *   ios.push { udid, bundleId, path, blob }   -> { bytes }
 *   ios.prepare, ios.ui.screen, ios.ui.tap, ios.ui.swipe, ios.ui.type, ios.ui.key
 *                                             WebDriverAgent (wda-ops.js)
 *
 * Channel `ios { op, udid, ... }` (stream 0 from the bridge, then `exit { code: 0 }`;
 * a failure refuses the open or closes the channel with its code):
 *
 *   screenshot { type: "png" | "jpeg" }       the picture
 *   pull { bundleId, path, maxBytes }         the file (DEVICE_FILE_TOO_LARGE)
 *   logs { predicate?, last?, level?, maxBytes }
 *                                             `log show --style compact` output, its
 *                                             last maxBytes; level default|info|debug
 *   crashes { bundleId?, count?, maxBytes }   one JSON line per report, newest first
 *   source { maxBytes? }, video               WebDriverAgent (wda-ops.js)
 *
 * Every request is answered within its budget (protocol/ios-budgets.js), with
 * DEVICE_BRIDGE_TIMEOUT when its work is not done by then; AgentPier waits that
 * long and a margin.
 *
 * Guards: the udid must be one the tracker lists (DEVICE_SIMULATOR_MISSING, after
 * one fresh read); app, file and screen operations need it booted
 * (DEVICE_NOT_RUNNING); erase and delete need the bridge's own word that it created
 * it (DEVICE_SIMULATOR_NOT_OWNED), whatever the server asked. At most
 * MAX_IOS_CHANNELS (4) `ios` channels are open at once (DEVICE_BRIDGE_BUSY); the
 * limits on creating, booting and installing are simulator-ops.js's. Shutdown,
 * erase and delete end the simulator's WebDriverAgent runner first.
 *
 * Apps: a simulator app is a plain process of the owner's user on this Mac, so
 * the owner decides on the Mac itself whether code may be put on a simulator
 * (`appsAllowed()`, the config's `simulatorApps`, on unless turned off, ios.js):
 * while it is off `ios.install` and `ios.push` (a file, say a library, into an
 * app's container) are refused DEVICE_BRIDGE_SIMULATOR_APPS_OFF. Launching what is installed, an app's own URL
 * scheme and `pull` need no consent: WebDriverAgent, which has no authentication
 * on loopback, can launch any installed app anyway (wda-runner.js).
 */
const BOOTED = new Set([
  "ios.launch",
  "ios.terminate",
  "ios.openurl",
  "ios.apps",
  "ios.install",
  "ios.push",
  "screenshot",
  "pull",
  "logs",
  "ios.ui.screen",
  "ios.ui.tap",
  "ios.ui.swipe",
  "ios.ui.type",
  "ios.ui.key",
  "source",
  "video",
]);
const OWNED = new Set(["ios.erase", "ios.delete"]);
const MAX_LOG_BYTES = 16 << 20;
const MAX_CRASH_BYTES = 16 << 20;
const MAX_CRASHES = 5;
const MAX_SOURCE_BYTES = 16 << 20;
// What ends a simulator's WebDriverAgent runner first.
const ENDS_RUNNER = new Set(["ios.shutdown", "ios.erase", "ios.delete"]);
// `ios` channels open at once per bridge (DEVICE_BRIDGE_BUSY beyond).
export const MAX_IOS_CHANNELS = 4;
export const REQUESTS = Object.freeze([
  "ios.create",
  "ios.boot",
  "ios.shutdown",
  "ios.erase",
  "ios.delete",
  "ios.launch",
  "ios.terminate",
  "ios.openurl",
  "ios.apps",
  "ios.install",
  "ios.push",
  "ios.prepare",
  "ios.ui.screen",
  "ios.ui.tap",
  "ios.ui.swipe",
  "ios.ui.type",
  "ios.ui.key",
]);
export const CHANNEL_OPS = Object.freeze([
  "screenshot",
  "pull",
  "logs",
  "crashes",
  "source",
  "video",
]);

/**
 * The checked arguments of request or channel operation `op`: throws a refusal
 * for anything AgentPier may not ask. `simulator(udid)` is what the tracker lists
 * now (`{ fresh: true }`: read again first); `owned(udid)` the bridge's created
 * list.
 */
export async function checkIos(op, message, { simulator, owned, appsAllowed }) {
  if (op === "ios.create") return checkCreate(message);
  if (op === "ios.prepare") return { retry: message.retry === true };
  const udid = checkUdid(message.udid);
  let found = await simulator(udid);
  if (!found) throw bridgeError("DEVICE_SIMULATOR_MISSING");
  if (OWNED.has(op) && !owned(udid)) throw bridgeError("DEVICE_SIMULATOR_NOT_OWNED");
  // Booted in Simulator.app since the last poll: one fresh read tells.
  if (BOOTED.has(op) && found.state !== "booted")
    found = await simulator(udid, { fresh: true });
  if (!found) throw bridgeError("DEVICE_SIMULATOR_MISSING");
  if (BOOTED.has(op) && found.state !== "booted") throw bridgeError("DEVICE_NOT_RUNNING");
  const appsOff = () => bridgeError("DEVICE_BRIDGE_SIMULATOR_APPS_OFF");
  switch (op) {
    case "ios.launch":
      return { udid, bundleId: checkBundleId(message.bundleId) };
    case "ios.terminate":
      return { udid, bundleId: checkBundleId(message.bundleId) };
    case "ios.openurl":
      return { udid, url: checkUrl(message.url) };
    case "ios.apps":
      return { udid, all: message.all === true };
    case "ios.install":
      if (!appsAllowed()) throw appsOff();
      return { udid, blob: message.blob };
    case "ios.push":
      if (!appsAllowed()) throw appsOff();
      return {
        udid,
        bundleId: checkBundleId(message.bundleId),
        path: message.path,
        blob: message.blob,
      };
    case "screenshot":
      if (message.type !== undefined && !["png", "jpeg"].includes(message.type))
        throw bridgeError("DEVICE_BRIDGE_VERB_REFUSED");
      return { udid, type: message.type ?? "png" };
    case "pull":
      return {
        udid,
        bundleId: checkBundleId(message.bundleId),
        path: message.path,
        maxBytes: checkMaxBytes(message.maxBytes, BLOB_MAX_BYTES),
      };
    case "logs":
      return {
        udid,
        predicate: checkPredicate(message.predicate),
        last: checkLast(message.last),
        level: checkLevel(message.level),
        maxBytes: checkMaxBytes(message.maxBytes, MAX_LOG_BYTES),
      };
    case "ios.ui.screen":
    case "ios.ui.tap":
    case "ios.ui.swipe":
    case "ios.ui.type":
    case "ios.ui.key":
      return { udid, ...checkUi(op, message) };
    case "source":
      return {
        udid,
        maxBytes:
          message.maxBytes === undefined
            ? MAX_SOURCE_BYTES
            : checkMaxBytes(message.maxBytes, MAX_SOURCE_BYTES),
      };
    case "crashes":
      return {
        udid,
        bundleId:
          message.bundleId === undefined || message.bundleId === null
            ? null
            : checkBundleId(message.bundleId),
        count:
          message.count === undefined
            ? MAX_CRASHES
            : checkMaxBytes(message.count, MAX_CRASHES),
        maxBytes: checkMaxBytes(message.maxBytes, MAX_CRASH_BYTES),
      };
    default:
      return { udid };
  }
}

// `work`, or DEVICE_BRIDGE_TIMEOUT once `ms` passed (the work itself goes on).
export function withinBudget(work, ms) {
  let timer;
  const over = new Promise((_, reject) => {
    timer = setTimeout(() => reject(bridgeError("DEVICE_BRIDGE_TIMEOUT")), ms);
    timer.unref?.();
  });
  return Promise.race([work, over]).finally(() => clearTimeout(timer));
}

/**
 * The `ios.*` request handlers and the `ios` channel's onOpen over `ops`
 * (simulator-ops.js and wda-ops.js); `runners` (wda-runner.js) are ended before a
 * simulator shuts down. `budgets` replaces IOS_REQUEST_BUDGET_MS in tests.
 */
export function iosChannels({
  ops,
  tracker,
  created,
  appsAllowed,
  runners,
  budgets = IOS_REQUEST_BUDGET_MS,
}) {
  const context = {
    async simulator(udid, { fresh = false } = {}) {
      if (!fresh && tracker.get(udid)) return tracker.get(udid);
      await tracker.refresh().catch(() => {});
      return tracker.get(udid);
    },
    owned: (udid) => created.has(udid),
    appsAllowed,
  };
  const run = async (type, args) => {
    if (ENDS_RUNNER.has(type)) runners?.end(args.udid);
    const answer = await ops[type.slice(4)](args);
    // The runner is the bridge's, not one of the simulator's apps.
    if (type === "ios.apps")
      return { apps: answer.apps.filter((app) => app.bundleId !== WDA_BUNDLE) };
    return answer;
  };
  const messages = Object.fromEntries(
    REQUESTS.map((type) => [
      type,
      (message) =>
        withinBudget(
          (async () => run(type, await checkIos(type, message, context)))(),
          budgets[type.slice(4)],
        ),
    ]),
  );
  let open = 0;
  return {
    messages,
    async open(channel, message) {
      if (channel.kind !== "ios" || !CHANNEL_OPS.includes(message.op))
        throw bridgeError("DEVICE_BRIDGE_VERB_REFUSED");
      if (open >= MAX_IOS_CHANNELS) throw bridgeError("DEVICE_BRIDGE_BUSY");
      open++;
      channel.closed.then(
        () => open--,
        () => open--,
      );
      const args = await checkIos(message.op, message, context);
      return ops[message.op](channel, args);
    },
  };
}
