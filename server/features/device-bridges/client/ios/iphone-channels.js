import { bridgeError } from "../../protocol/frames.js";
import { IPHONE_REQUEST_BUDGET_MS } from "../../protocol/ios-budgets.js";
import { BLOB_MAX_BYTES } from "../blob-cache.js";
import { CHANNEL_OPS, MAX_IOS_CHANNELS, withinBudget } from "./ios-channels.js";
import {
  checkBundleId,
  checkDevicePath,
  checkIphoneUdid,
  checkMaxBytes,
  checkUrl,
} from "./ios-guards.js";

/*
 * What AgentPier asks of the iPhones of a bridge's Mac besides their screens
 * (iphone-ops.js does it), each checked here first (`checkIphone`). The names are
 * the simulators' (ios-channels.js); ios-router.js sends a message here when its
 * udid is an iPhone's.
 *
 * Requests (`mux.request`; the answer's fields, or `failed { code, detail }`):
 *
 *   ios.apps { udid, all? }                   -> { apps: [{ bundleId, name, type }] }
 *   ios.install { udid, blob }                -> { bundleId }
 *   ios.launch { udid, bundleId }             -> { pid | null }
 *   ios.terminate { udid, bundleId }          -> { stopped }
 *   ios.openurl { udid, url }                 -> {}
 *   ios.push { udid, bundleId, path, blob }   -> { bytes }
 *
 * Channel `ios { op, udid, ... }` (stream 0 from the bridge, then `exit { code: 0 }`;
 * a refusal refuses the open, a failure later closes the channel with its code):
 *
 *   pull { bundleId, path, maxBytes }         the file (DEVICE_FILE_TOO_LARGE)
 *   logs { bundleId?, maxBytes }              the console lines of the apps
 *                                             AgentPier launched, `<bundleId>: `
 *                                             before each, their last maxBytes
 *   crashes { bundleId?, count?, maxBytes }   one JSON line per report, newest first
 *
 * The screen's requests and channels (ios.prepare, ios.ui.*, screenshot, source,
 * video) need the phone's UI driver and answer DEVICE_NOT_SUPPORTED until it is
 * served.
 *
 * Every request is answered within its budget (protocol/ios-budgets.js
 * IPHONE_REQUEST_BUDGET_MS), with DEVICE_BRIDGE_TIMEOUT when its work is not done
 * by then.
 *
 * Guards: the udid must have an iPhone's shape and be one the tracker lists
 * `ready` (after one fresh read): DEVICE_IPHONE_DISCONNECTED for a phone it does
 * not list or that is not connected, else the code of its state
 * (DEVICE_IPHONE_UNPAIRED, DEVICE_IPHONE_DEVELOPER_MODE_OFF,
 * DEVICE_IPHONE_PREPARING, DEVICE_IPHONE_OS_TOO_OLD). A request that fails on the
 * phone has the tracker read again at once, and is answered with the phone's new
 * state when it is no longer ready. Bundle ids, container paths (ios-guards.js
 * checkDevicePath), URLs and sizes are checked values; AgentPier's own runner is
 * no bundle id it may name. At most MAX_IOS_CHANNELS `ios` channels are open at
 * once for the iPhones (DEVICE_BRIDGE_BUSY).
 *
 * Apps and files: an iPhone app runs sandboxed on the phone and installs only when
 * it is signed for that phone, so the simulators' apps switch (`simulatorApps`)
 * does not apply: the owner added the iPhone in AgentPier, and that is the consent.
 */
export const IPHONE_REQUESTS = Object.freeze([
  "ios.launch",
  "ios.terminate",
  "ios.openurl",
  "ios.apps",
  "ios.install",
  "ios.push",
]);
export const IPHONE_CHANNEL_OPS = Object.freeze(["pull", "logs", "crashes"]);
const MAX_LOG_BYTES = 16 << 20;
const MAX_CRASH_BYTES = 16 << 20;
const MAX_CRASHES = 5;
// The found state of a phone that is not ready, as the refusal.
export const STATE_CODES = Object.freeze({
  disconnected: "DEVICE_IPHONE_DISCONNECTED",
  unpaired: "DEVICE_IPHONE_UNPAIRED",
  "developer-mode-off": "DEVICE_IPHONE_DEVELOPER_MODE_OFF",
  preparing: "DEVICE_IPHONE_PREPARING",
  "os-too-old": "DEVICE_IPHONE_OS_TOO_OLD",
});
const notReady = (found) =>
  bridgeError(STATE_CODES[found?.state] ?? "DEVICE_IPHONE_DISCONNECTED");
const optionalBundle = (value) =>
  value === undefined || value === null ? null : checkBundleId(value);

/**
 * The checked arguments of request or channel operation `op`: throws a refusal
 * for anything AgentPier may not ask. `iphone(udid, { fresh })` is what the tracker
 * lists now (`fresh`: read again first).
 */
export async function checkIphone(op, message, { iphone }) {
  const udid = checkIphoneUdid(message.udid);
  let found = await iphone(udid);
  if (found?.state !== "ready") found = await iphone(udid, { fresh: true });
  if (found?.state !== "ready") throw notReady(found);
  switch (op) {
    case "ios.launch":
    case "ios.terminate":
      return { udid, bundleId: checkBundleId(message.bundleId) };
    case "ios.openurl":
      return { udid, url: checkUrl(message.url) };
    case "ios.apps":
      return { udid, all: message.all === true };
    case "ios.install":
      return { udid, blob: message.blob };
    case "ios.push":
      return {
        udid,
        bundleId: checkBundleId(message.bundleId),
        path: checkDevicePath(message.path),
        blob: message.blob,
      };
    case "pull":
      return {
        udid,
        bundleId: checkBundleId(message.bundleId),
        path: checkDevicePath(message.path),
        maxBytes: checkMaxBytes(message.maxBytes, BLOB_MAX_BYTES),
      };
    case "logs":
      return {
        udid,
        bundleId: optionalBundle(message.bundleId),
        maxBytes: checkMaxBytes(message.maxBytes, MAX_LOG_BYTES),
      };
    case "crashes":
      return {
        udid,
        bundleId: optionalBundle(message.bundleId),
        count:
          message.count === undefined
            ? MAX_CRASHES
            : checkMaxBytes(message.count, MAX_CRASHES),
        maxBytes: checkMaxBytes(message.maxBytes, MAX_CRASH_BYTES),
      };
    default:
      throw bridgeError("DEVICE_BRIDGE_VERB_REFUSED");
  }
}

/**
 * The iPhones' `ios.*` request handlers and their `ios` channel's onOpen over
 * `ops` (iphone-ops.js) and `tracker` (iphone-tracker.js). `budgets` replaces
 * IPHONE_REQUEST_BUDGET_MS in tests.
 */
export function iphoneChannels({ ops, tracker, budgets = IPHONE_REQUEST_BUDGET_MS }) {
  const context = {
    async iphone(udid, { fresh = false } = {}) {
      if (fresh) await tracker.refresh().catch(() => {});
      return tracker.get(udid);
    },
  };
  // A failure on the phone: is it still there and ready?
  const failure = async (error, udid) => {
    if (typeof error?.code !== "string" || !error.code.startsWith("DEVICE_IPHONE_"))
      return error;
    const found = await context.iphone(udid, { fresh: true });
    return found?.state === "ready" ? error : notReady(found);
  };
  const messages = Object.fromEntries(
    IPHONE_REQUESTS.map((type) => [
      type,
      (message) =>
        withinBudget(
          (async () => {
            const args = await checkIphone(type, message, context);
            try {
              return await ops[type.slice(4)](args);
            } catch (error) {
              throw await failure(error, args.udid);
            }
          })(),
          budgets[type.slice(4)],
        ),
    ]),
  );
  let open = 0;
  return {
    messages,
    async open(channel, message) {
      if (channel.kind !== "ios" || !CHANNEL_OPS.includes(message?.op))
        throw bridgeError("DEVICE_BRIDGE_VERB_REFUSED");
      if (!IPHONE_CHANNEL_OPS.includes(message.op))
        throw bridgeError("DEVICE_NOT_SUPPORTED");
      if (open >= MAX_IOS_CHANNELS) throw bridgeError("DEVICE_BRIDGE_BUSY");
      open++;
      channel.closed.then(
        () => open--,
        () => open--,
      );
      const args = await checkIphone(message.op, message, context);
      return ops[message.op](channel, args);
    },
  };
}
