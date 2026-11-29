import { androidManifest } from "../../../../server/features/devices/android-manifest.js";
import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";
import { codeText } from "../device-view.js";

// What the Devices page shows of the device bridges: the computers that offer the
// Android phones plugged into them (GET /api/devices/bridges, live topic
// `devices.bridges`, server/features/device-bridges/). Pure, so every state is tested
// without a browser (tests/unit/bridge-view.test.js).

const updateStates = ["current", "updating", "outdated", "manual", "failed"];
const phoneStates = ["device", "unauthorized", "offline", "unidentified", "ambiguous"];

/** Whether `value` is the bridges view this build can show. */
export const validBridges = (value) =>
  !!value &&
  Array.isArray(value.bridges) &&
  Array.isArray(value.codes) &&
  value.bridges.every(
    (bridge) => typeof bridge?.id === "string" && typeof bridge.name === "string",
  );

/** "online", "offline" or "needs-update" (it speaks a protocol AgentPier dropped). */
export function bridgeStatus(bridge) {
  if (bridge?.protocol?.outdated || bridge?.protocol?.supported === false)
    return "needs-update";
  return bridge?.online ? "online" : "offline";
}

const statusTones = { online: "ok", offline: "idle", "needs-update": "warn" };

/**
 * Why a bridge or its adb cannot serve phones, in words: a problem code of its
 * client (`capabilities.android.problem`, or a problem of the bridge itself such as
 * LOCAL_NETWORK_BLOCKED). An unknown code shows itself.
 */
export function bridgeProblemText(problem) {
  if (typeof problem !== "string" || !problem) return "";
  const text = copy.adbProblems[problem];
  if (typeof text === "function") return text(androidManifest.platformTools.version);
  return text ?? copy.unknownCode(problem);
}

// What failed of the version AgentPier pins now: the bridge's own build
// (`failedHash`), its own Node that was rolled back (`failedNode`), or that Node
// could not be installed there (`nodeRefused`). A refusal of an earlier pin is history.
function failedParts(update) {
  const { update: text } = copy.bridges;
  const parts = [];
  if (update.target && update.failedHash === update.target) parts.push(text.failed);
  const pin = update.nodeTarget;
  if (pin && update.failedNode === pin)
    parts.push(text.nodeFailed(pin, update.node ?? ""));
  else if (pin && update.nodeRefused?.version === pin)
    parts.push(text.nodeRefused(pin, codeText(update.nodeRefused.code)));
  return parts.length ? parts : [text.failed];
}

/**
 * The update line of `update` (the topic's `{ state, problem, … }`), or "": the
 * computer updates by itself, waits for its phones, has automatic updates off
 * ("manual") or failed what AgentPier offers: its build, its own Node.js that was
 * rolled back, or a Node.js it could not install (each said). A refusal of the last
 * request (`problem`) is said instead where it says more.
 */
export function updateLabel(update) {
  if (!update || !updateStates.includes(update.state)) return "";
  if (update.problem && update.state !== "updating" && update.state !== "current")
    return codeText(update.problem);
  if (update.state === "failed") return failedParts(update).join(" ");
  return copy.bridges.update[update.state];
}

// The operating system as people name it.
const systemName = (os) => copy.bridges.os[os] ?? os;

/**
 * The view of one `bridge`: `{ tone, stateText, sub, problem, note, update,
 * actions }`. `sub` names its system and, while it is away, when it was last seen
 * (`time(ms)` formats a moment); `problem` is why adb cannot run there (an alert),
 * `note` a step that is under way (adb downloading); `update` the update line.
 * `actions` are `{ kind: "update" | "retry" | "rename" | "unpair", label, name }`:
 * "update" while a newer version waits and the computer is online, "retry" (behind
 * a confirmation, it forces the version again) once that version failed there.
 */
export function bridgeRowView(bridge, { time = (at) => String(at) } = {}) {
  const { bridges: text } = copy;
  const status = bridgeStatus(bridge);
  const details = [];
  if (bridge.os)
    details.push(
      bridge.arch
        ? text.system(systemName(bridge.os), bridge.arch)
        : systemName(bridge.os),
    );
  if (bridge.node) details.push(text.node(bridge.node));
  if (!bridge.online)
    details.push(
      Number.isFinite(bridge.lastSeenAt)
        ? text.lastSeen(time(bridge.lastSeenAt))
        : text.neverSeen,
    );
  const problem = bridge.problem ?? bridge.capabilities?.android?.problem ?? null;
  const waiting = problem === "ADB_DOWNLOADING";
  const update = bridge.update ?? null;
  const actions = [];
  if (bridge.online && update && ["outdated", "manual"].includes(update.state))
    actions.push({
      kind: "update",
      label: text.updateNow,
      name: text.updateNamed(bridge.name),
    });
  if (bridge.online && update?.state === "failed")
    actions.push({
      kind: "retry",
      label: text.updateAgain,
      name: text.updateAgainNamed(bridge.name),
    });
  actions.push(
    { kind: "rename", label: text.rename, name: text.renameNamed(bridge.name) },
    { kind: "unpair", label: text.unpair, name: text.unpairNamed(bridge.name) },
  );
  return {
    tone: statusTones[status],
    stateText: text.states[status],
    sub: details.join(" · "),
    // What a bridge that is away said last stays true of it: shown as it said.
    problem: problem && !waiting ? bridgeProblemText(problem) : "",
    note: waiting ? bridgeProblemText(problem) : "",
    outdated: status === "needs-update" ? codeText("DEVICE_BRIDGE_OUTDATED") : "",
    update: status === "needs-update" ? "" : updateLabel(update),
    updateTone: update?.state === "failed" ? "error" : "",
    actions,
  };
}

/**
 * The view of a phone `bridge` found: `{ label, sub, addable, reason, added }`. Only
 * a phone that answers (`device`) and is not added yet can be added; an
 * unauthorized, offline, unidentified or ambiguous one says why not. `devices` is
 * the device list, to name the device a phone was added as.
 */
export function foundPhoneView(phone, devices = []) {
  const { found: text } = copy.bridges;
  const state = phoneStates.includes(phone?.state) ? phone.state : "offline";
  const model = [phone.manufacturer, phone.model].filter(Boolean).join(" ");
  const label = model || phone.identity;
  const transports = (Array.isArray(phone.transports) ? phone.transports : [])
    .map((transport) => text.transports[transport] ?? transport)
    .join(" + ");
  const sub = [phone.android ? text.android(phone.android) : "", transports]
    .filter(Boolean)
    .join(" · ");
  const device = phone.deviceId
    ? devices.find((entry) => entry.id === phone.deviceId)
    : null;
  return {
    label,
    sub,
    added: phone.deviceId ? text.added(device?.name ?? label) : "",
    addable: state === "device" && !phone.deviceId,
    reason: phone.deviceId || state === "device" ? "" : text.reasons[state],
  };
}

/** The name a phone gets by default: its model, as the server names it. */
export const defaultPhoneName = (phone) =>
  String(phone?.model || phone?.identity || "").slice(0, 40);

/**
 * Where a pairing stands: `{ state, bridge, claimedBy }`, `state` "waiting" for the
 * computer, "paired" (it claimed the code and has not connected yet), "connected",
 * or "expired". `codes` and `bridges` are the topic's; `made` is the answer of the
 * pairing request with `deadline`, the local time it runs out (receipt time plus
 * the server's `expiresInMs`, so a skewed clock does not matter; `expiresAt` without
 * it). `listed` says whether the topic has shown the code since (a code it no longer
 * lists ran out, or AgentPier restarted); `claimed` is the bridge that claimed it,
 * once seen: the topic prunes a claimed code after 10 minutes, and the dialog keeps
 * following that bridge.
 */
export function pairingState(
  codes,
  made,
  bridges,
  { now = Date.now(), listed = true, claimed = null } = {},
) {
  const entry = (Array.isArray(codes) ? codes : []).find((code) => code.id === made?.id);
  const claimedBy = entry?.claimedBy ?? claimed;
  if (claimedBy) {
    const bridge = (Array.isArray(bridges) ? bridges : []).find(
      (item) => item.id === claimedBy,
    );
    return {
      state: bridge?.online ? "connected" : "paired",
      bridge: bridge ?? null,
      claimedBy,
    };
  }
  const deadline = made?.deadline ?? made?.expiresAt;
  if ((!entry && listed) || !Number.isFinite(deadline) || now >= deadline)
    return { state: "expired", bridge: null, claimedBy: null };
  return { state: "waiting", bridge: null, claimedBy: null };
}

/** How long a code has left, as "m:ss". */
export function countdown(expiresAt, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** What an address of the pairing answer is called (`via`: tailscale, network, local). */
export const addressLabel = (address) =>
  copy.pairDialog.via[address?.via] ?? String(address?.via ?? "");

/** Whether the token travels unencrypted over the network on `address`. */
export const plainHttp = (address) =>
  address?.via === "network" ||
  /^http:\/\/(?!127\.|localhost|\[::1\])/.test(address?.url ?? "");

const ANDROID_TERMS = " --accept-android-terms";

/**
 * The one-step command for `address` (the server's, which carries
 * --accept-plain-http on a LAN address), with --accept-android-terms when the owner
 * accepted Google's terms for the platform tools here (`terms`).
 */
export const pairCommand = (address, { terms = false } = {}) =>
  `${address.command}${terms ? ANDROID_TERMS : ""}`;

/**
 * The same as three commands, for a reader who wants to see the script first:
 * download it, run it (it installs only), then pair with the code.
 */
export function pairSteps(address, code, { terms = false } = {}) {
  const script = "agentpier-device-bridge-install.sh";
  const flags = `${plainHttp(address) ? " --accept-plain-http" : ""}${terms ? ANDROID_TERMS : ""}`;
  return [
    `curl -fsSL ${address.url}/bridge/install.sh -o ${script}`,
    `sh ${script}`,
    `~/.local/bin/agentpier-device-bridge pair ${code} --url ${address.url}${flags}`,
  ];
}

/** Google's terms for the platform tools the bridge downloads after acceptance. */
export const androidTerms = () => ({
  version: androidManifest.platformTools.version,
  licence: androidManifest.licences.find((entry) => entry.id === "android-sdk-license"),
});
