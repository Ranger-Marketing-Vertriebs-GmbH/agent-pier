import { devicesCopy as copy } from "../../../lib/i18n/messages/devices.js";

// What the Devices page shows of the real iPhones a paired Mac serves: its hello's
// `ios-device` capability (server/features/device-bridges/bridge-hello.js: Xcode,
// the paid Apple teams Xcode lists, the chosen team, the UI driver's build) and the
// iPhones it found (the topic's `iphones`, bridge-iphones.js). Pure, so every state
// is tested without a browser (tests/unit/iphone-view.test.js).

const capabilityOf = (bridge) => bridge?.capabilities?.["ios-device"] ?? null;
const iphoneStates = [
  "ready",
  "unpaired",
  "developer-mode-off",
  "preparing",
  "os-too-old",
  "disconnected",
];
// The Mac's problems that are about signing: its found iPhones still show, with the
// team control, but none can be added (iphone-source.js).
export const SIGNING_PROBLEMS = Object.freeze([
  "XCODE_NO_ACCOUNT",
  "TEAM_NOT_SET",
  "TEAM_FREE",
  "TEAM_UNKNOWN",
]);
// The UI driver's problems that "Try again" builds once more after (POST
// …/ios/prepare { target: "iphone", retry: true }).
const RETRIED = [
  "WDA_DOWNLOAD_FAILED",
  "WDA_BUILD_FAILED",
  "WDA_SIGNING_FAILED",
  "WDA_KEYCHAIN_LOCKED",
  "XCODE_NO_ACCOUNT",
  "WDA_FAILED",
];
/** What a locked login keychain needs once on the Mac, so codesign may use the key. */
export const KEYCHAIN_COMMAND =
  "security set-key-partition-list -S apple-tool:,apple:,codesign: -s ~/Library/Keychains/login.keychain-db";

/**
 * Whether and how `bridge` serves real iPhones: `{ state, code, team, teams, wda }`.
 * `state` is "none" (not a Mac with the capability), "problem" (Xcode, devicectl,
 * the account or the team keeps iPhones from working, or the UI driver failed:
 * `code` says which), "building" (the UI driver is being fetched or built) or
 * "ready". `team` is the chosen `{ id, name }` (name null when Xcode no longer
 * lists it), `teams` the paid teams Xcode lists there.
 */
export function iphoneStatus(bridge) {
  const ios = capabilityOf(bridge);
  if (!ios) return { state: "none", code: null };
  const wda = ios.wda ?? { version: null, state: "absent", problem: null };
  const wdaProblem = wda.problem ?? (wda.state === "failed" ? "WDA_FAILED" : null);
  const code = ios.problem ?? wdaProblem ?? null;
  const state = code
    ? "problem"
    : ["downloading", "building"].includes(wda.state)
      ? "building"
      : "ready";
  return {
    state,
    code,
    team: ios.team ?? null,
    teams: Array.isArray(ios.teams) ? ios.teams : [],
    wda,
  };
}

/** Whether the Mac of `bridge` can sign for an iPhone the owner adds now. */
export function canSign(bridge) {
  const ios = capabilityOf(bridge);
  return bridge?.online === true && !!ios && !ios.problem && !!ios.team?.id;
}

/**
 * The text of a Mac's iPhone problem `code` (the capability's, or with `driver`
 * its UI driver's); `team` names a team Xcode no longer lists. An unknown code shows itself.
 */
export function iphoneProblemText(code, { team = null, driver = false } = {}) {
  if (typeof code !== "string" || !code) return "";
  const { iphones, iphoneWda } = copy.bridges;
  // A UI driver's problem in its own words (its XCODE_NO_ACCOUNT came from the
  // build), the Mac's in the capability's.
  const text = driver
    ? (iphoneWda[code] ?? iphones.problems[code])
    : (iphones.problems[code] ?? iphoneWda[code]);
  if (typeof text === "function") return text(team?.id ?? "");
  return text ?? copy.unknownCode(code);
}

// The team select: the paid teams Xcode lists, "None", and a chosen team Xcode no
// longer lists as a disabled entry, so the select shows what is set.
function teamControl(status, bridge) {
  const { iphones: text } = copy.bridges;
  if (!status.teams.length) return null;
  const options = [
    { value: "", label: text.teamNone },
    ...status.teams.map((team) => ({
      value: team.id,
      label: team.name ? text.teamOption(team.name, team.id) : team.id,
    })),
  ];
  const chosen = status.team?.id ?? "";
  if (chosen && !status.teams.some((team) => team.id === chosen))
    options.push({ value: chosen, label: text.teamUnlisted(chosen), disabled: true });
  return {
    value: chosen,
    options,
    disabled: bridge?.online !== true,
    label: text.team,
    hint: text.teamHint,
  };
}

/**
 * The iPhone part of a Mac's row, or null for a computer without the capability:
 * `{ line, problem, keychain, team, wda, found }`. `line` says whether iPhones can
 * be used (with the team's name), that the UI driver is being built, or that the
 * Mac is offline; `problem` is why not, in words (an alert); `keychain` whether to
 * show the one-time keychain command (WDA_KEYCHAIN_LOCKED); `team` the team select
 * `{ value, options, disabled, label, hint }` (null while Xcode lists no paid team:
 * the problem says why); `wda` the UI driver's line `{ text, alert, retry }`;
 * `found` whether the found iPhones are listed (online, and no problem of Xcode or
 * devicectl).
 */
export function iphoneRowView(bridge) {
  const status = iphoneStatus(bridge);
  if (status.state === "none") return null;
  const { iphones: text, iphoneWda: wdaText } = copy.bridges;
  if (bridge?.online !== true)
    return {
      line: text.offline,
      problem: "",
      keychain: false,
      team: null,
      wda: null,
      found: false,
    };
  const ios = capabilityOf(bridge);
  const macProblem = ios.problem ?? null;
  const { wda } = status;
  const wdaProblem = wda.problem ?? (wda.state === "failed" ? "WDA_FAILED" : null);
  const ready = status.team?.name || status.team?.id || "";
  const line = macProblem
    ? text.unavailable
    : wdaProblem
      ? text.driverFailed
      : status.state === "building"
        ? text.building
        : text.ready(ready);
  // The UI driver's line: its state, or what failed with "Try again". Without a
  // usable team nothing is built, so it is left out.
  let wdaLine = null;
  if (wdaProblem && wdaProblem !== macProblem)
    wdaLine = {
      text: iphoneProblemText(wdaProblem, { driver: true }),
      alert: true,
      retry: RETRIED.includes(wdaProblem),
    };
  else if (!macProblem)
    wdaLine = {
      text:
        wda.state === "ready"
          ? wdaText.ready(wda.version ?? "")
          : (wdaText[wda.state] ?? wdaText.absent),
      alert: false,
      retry: false,
    };
  return {
    line,
    problem: macProblem ? iphoneProblemText(macProblem, { team: status.team }) : "",
    keychain: wdaProblem === "WDA_KEYCHAIN_LOCKED",
    team: teamControl(status, bridge),
    wda: wdaLine,
    found: !macProblem || SIGNING_PROBLEMS.includes(macProblem),
  };
}

/**
 * The view of an iPhone `bridge` found: `{ label, sub, added, addable, reason }`.
 * Only a `ready` one that is not added yet, on a Mac that can sign (`signing`), can
 * be added; any other state names the step the owner takes on the phone, and a
 * ready one on a Mac that cannot sign says so. `devices` is the device list, to
 * name the device it was added as.
 */
export function foundIphoneView(iphone, devices = [], { signing = true } = {}) {
  const { iphones: text } = copy.bridges;
  const state = iphoneStates.includes(iphone?.state) ? iphone.state : "disconnected";
  const label = String(iphone?.name || iphone?.model || iphone?.udid || "");
  const sub = [
    iphone?.model && iphone.model !== label ? iphone.model : "",
    iphone?.os ? text.ios(iphone.os) : "",
    text.transports[iphone?.transport] ?? "",
    text.states[state],
  ]
    .filter(Boolean)
    .join(" · ");
  const device = iphone?.deviceId
    ? (Array.isArray(devices) ? devices : []).find(
        (entry) => entry.id === iphone.deviceId,
      )
    : null;
  const added = !!iphone?.deviceId;
  return {
    label,
    sub,
    added: added ? text.added(device?.name ?? label) : "",
    addable: !added && state === "ready" && signing,
    reason: added
      ? ""
      : state !== "ready"
        ? text.steps[state]
        : signing
          ? ""
          : text.needsSigning,
  };
}

/** The name a found iPhone gets by default: its name on the Mac. */
export const defaultIphoneName = (iphone) =>
  String(iphone?.name || iphone?.model || "").slice(0, 40);

/**
 * The first iPhone a Mac found that can be added (`{ bridge, iphone }`), or null,
 * for ⌘K "Add iPhone".
 */
export function firstAddableIphone(bridges, devices = []) {
  for (const bridge of Array.isArray(bridges) ? bridges : []) {
    const signing = canSign(bridge);
    for (const iphone of Array.isArray(bridge.iphones) ? bridge.iphones : [])
      if (foundIphoneView(iphone, devices, { signing }).addable)
        return { bridge, iphone };
  }
  return null;
}

/** Whether a device of the list is an iPhone (a phone of a Mac, platform iOS). */
export const isIphone = (device) => device?.kind === "phone" && device.platform === "ios";
