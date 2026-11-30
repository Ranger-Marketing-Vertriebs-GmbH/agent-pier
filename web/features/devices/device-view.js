import { SIMULATOR_LIMITS } from "../../../server/features/devices/simulator-limits.js";
import { devicesCopy as copy } from "../../lib/i18n/messages/devices.js";

// What the Devices area (menu › Devices) shows of the values the server reports:
// the installation (GET /api/devices/installation, live topic `devices.installation`)
// and the devices (GET /api/devices, live topic `devices`). Pure, so every state is
// tested without a browser.

const installationStates = [
  "absent",
  "downloading",
  "unpacking",
  "checking",
  "removing",
  "installed",
  "failed",
];
const deviceStates = ["stopped", "starting", "running", "stopping", "failed"];
const working = ["downloading", "unpacking", "checking", "removing"];

/** Whether `status` is an installation status this build can show. */
export const validInstallation = (status) =>
  !!status &&
  installationStates.includes(status.state) &&
  typeof status.available === "boolean" &&
  !!status.pinned?.image;

/** Whether `view` is a device view this build can show. */
export const validDevices = (view) =>
  !!view &&
  Array.isArray(view.devices) &&
  typeof view.availability?.available === "boolean" &&
  Number.isInteger(view.settings?.maxDevices);

/**
 * The text of a refusal or failure `code`, a known one in words that say what the
 * owner can do; an unknown code shows itself. `detail` is what came with the code:
 * `{ missing }` names the libraries of DEVICES_SDK_UNUSABLE, `{ reason }` says why
 * devices are unavailable (DEVICE_UNAVAILABLE) or why adb could not be used
 * (DEVICE_ADB_FAILED), and that reason's text is the answer. `{ place }` names the
 * Mac whose own simulator limit refused (DEVICE_LIMIT_TOTAL, DEVICE_LIMIT_RUNNING).
 * `{ detail: "starting" }` of DEVICE_IPHONE_DRIVER_NOT_READY says the iPhone's UI
 * driver is starting, when iOS may be asking for the passcode.
 */
export function codeText(code, detail) {
  const known = (value) => typeof value === "string" && Object.hasOwn(copy.codes, value);
  if (typeof detail?.place === "string" && Object.hasOwn(copy.simulatorLimits, code))
    return copy.simulatorLimits[code](
      SIMULATOR_LIMITS[code === "DEVICE_LIMIT_TOTAL" ? "created" : "running"],
    );
  if (code === "DEVICES_SDK_UNUSABLE") {
    const missing = (Array.isArray(detail?.missing) ? detail.missing : []).filter(
      (name) => typeof name === "string" && name,
    );
    if (missing.length) return copy.sdkMissingLibraries(missing.join(", "));
  }
  if (code === "DEVICE_IPHONE_DRIVER_NOT_READY" && detail?.detail === "starting")
    return copy.iphoneDriverStarting;
  if (["DEVICE_UNAVAILABLE", "DEVICE_ADB_FAILED"].includes(code) && known(detail?.reason))
    return copy.codes[detail.reason];
  return known(code) ? copy.codes[code] : copy.unknownCode(String(code || "UNKNOWN"));
}

/** The text of a failed request: its code in words, else the request's own message. */
export const refusalText = (error) =>
  typeof error?.code === "string" && /^DEVICES?_/.test(error.code)
    ? codeText(error.code, error)
    : error?.message || copy.unknownCode("UNKNOWN");

// The components a device needs differ from the ones this AgentPier version pins.
const devicesOutdated = (status) =>
  status.installed.emulator !== status.pinned.emulator ||
  status.installed.platformTools !== status.pinned.platformTools ||
  !status.installed.images?.includes(status.pinned.image.id);

/**
 * Whether the helper for video and for typing any text is pinned and not installed
 * (an installation of an earlier AgentPier version, until its update): the view of
 * a device then shows pictures, and typing takes plain ASCII only.
 */
export const helperMissing = (status) =>
  !!status?.installed &&
  !!status.pinned?.scrcpy &&
  status.installed.scrcpy !== status.pinned.scrcpy;

// The installed components differ from the ones this AgentPier version pins.
const outdated = (status) =>
  !!status.installed && (devicesOutdated(status) || helperMissing(status));

/** Whether the system image a reset or a new device needs is installed. */
export const pinnedImageInstalled = (status) =>
  !!status?.installed?.images?.includes(status.pinned?.image?.id);

/**
 * The view of the installation `status`: `{ tone, state, running, progress, versions,
 * note, alert, actions }`. `tone` is a ListRow status tone; `progress` the running
 * step in words (`bytes(n)` formats a size; the byte counts cover every component of
 * the job); `versions` what is installed; `note` a plain remark; `alert` why the host
 * cannot run devices or what failed. `actions` are what the owner may do now, each
 * `{ kind: "install" | "retry" | "cancel" | "remove", label, hint, disabled }`.
 * `running` is how many devices hold a running slot: nothing is removed meanwhile.
 */
export function installationView(status, bytes, { running = 0 } = {}) {
  const { installation: text } = copy;
  const busy = working.includes(status.state);
  const { progress, failure, installed } = status;
  const download = bytes(status.pinned.downloadBytes || 0);
  const failed = failure?.code ? codeText(failure.code, failure.detail) : "";
  const component = text.components[progress?.component] ?? text.components.image;
  let step = "";
  if (status.state === "removing") step = text.removing;
  else if (busy && !progress) step = text.starting;
  else if (status.state === "downloading")
    step = text.downloading(
      component,
      bytes(progress.received || 0),
      bytes(progress.total || 0),
    );
  else if (busy) step = text[status.state](component);
  const remove = {
    kind: "remove",
    label: text.remove,
    hint: running > 0 ? text.removeBusyHint : text.removeHint,
    disabled: running > 0,
  };
  const install = { kind: "install", label: text.install, disabled: false };
  const retry = {
    kind: "retry",
    label: text.retry,
    hint: text.retryHint,
    disabled: false,
  };
  const base = {
    tone: "idle",
    state: text.states[status.state],
    running: busy,
    progress: step,
    versions: installed
      ? text.versions(
          installed.emulator ?? text.versionUnknown,
          installed.platformTools ?? text.versionUnknown,
          installed.images?.length ? installed.images.join(", ") : text.versionUnknown,
          installed.scrcpy ?? text.versionUnknown,
        )
      : "",
    note: "",
    alert: "",
    actions: [],
  };
  // A host that cannot run devices installs nothing; what is there can still go.
  if (!status.available)
    return {
      ...base,
      state: busy ? base.state : text.states.unavailable,
      tone: busy ? "working" : "idle",
      alert: codeText(status.reason),
      actions: installed && !busy ? [remove] : [],
    };
  if (status.state === "removing") return { ...base, tone: "working" };
  if (busy)
    return {
      ...base,
      tone: "working",
      note: status.updating ? text.updating : "",
      actions: [
        { kind: "cancel", label: text.cancel, hint: text.cancelHint, disabled: false },
      ],
    };
  if (status.state === "installed") {
    const stale = outdated(status);
    return {
      ...base,
      tone: failed || stale ? "warn" : "ok",
      // A failed update leaves the earlier installation in use: said beside it.
      alert: failed ? text.updateFailed(failed) : "",
      // Only the helper is missing: said in terms of what the owner sees until then.
      note:
        failed || !stale
          ? ""
          : devicesOutdated(status)
            ? text.updatePending
            : text.helperPending,
      actions: [
        ...(failed
          ? [retry]
          : stale
            ? [{ ...install, label: text.update, hint: text.updateHint }]
            : []),
        remove,
      ],
    };
  }
  if (status.state === "failed")
    return { ...base, tone: "error", alert: failed, actions: [retry, remove] };
  return {
    ...base,
    note: status.requested ? text.requested : "",
    actions: [{ ...install, hint: text.installHint(download) }],
  };
}

const tones = {
  stopped: "idle",
  starting: "working",
  running: "ok",
  stopping: "working",
  failed: "error",
};
const operations = { reset: "resetting", delete: "deleting" };
// The states in which a device holds a running slot.
const slots = ["starting", "running", "stopping"];

// How many assignments a row names; the rest is a count, so a device many sessions
// share keeps a short row on a phone.
const namedAssignments = 3;

// One assignment in words: "agent Home", "session Deploy", with "may reset and
// delete" where set. A pass (`passedBy`, a lead's device a member uses for a task)
// names the lead instead; a pass never resets or deletes.
function assignmentName(entry) {
  const { list: text } = copy;
  const raw = String(entry.name || entry.id);
  const name =
    entry.kind === "agent"
      ? text.assignedAgent(raw)
      : entry.kind === "session"
        ? text.assignedSession(raw)
        : raw;
  if (entry.passedBy && typeof entry.passedBy === "object") {
    const lead = String(entry.passedBy.name || "");
    return lead ? text.assignedPassed(name, lead) : text.assignedPassedUnnamed(name);
  }
  return entry.manage ? text.assignedManage(name) : name;
}

/**
 * Who a device is assigned to, in one line, or "": the first three by kind and name
 * (an agent, a session; with "may reset and delete" where set, or that a lead passed
 * the device on for a task), then how many more.
 */
export function assignmentText(assignments) {
  const { list: text } = copy;
  const names = (Array.isArray(assignments) ? assignments : [])
    .filter((entry) => entry && (entry.name || entry.id))
    .map(assignmentName);
  if (!names.length) return "";
  const shown = names.slice(0, namedAssignments).join(", ");
  const more = names.length - namedAssignments;
  return more > 0 ? text.assignedMore(shown, more) : text.assigned(shown);
}

// How many recent users a line names.
const namedUsers = 3;

/**
 * The agents and sessions that used a device recently (`recentUsers`, latest first),
 * as names in one line: "agent Home, session Deploy", the first three. "" for none.
 */
export function userNames(users) {
  const { list: text } = copy;
  return (Array.isArray(users) ? users : [])
    .filter((entry) => entry && (entry.name || entry.id))
    .slice(0, namedUsers)
    .map((entry) => {
      const name = String(entry.name || entry.id);
      return entry.kind === "agent"
        ? text.assignedAgent(name)
        : entry.kind === "session"
          ? text.assignedSession(name)
          : name;
    })
    .join(", ");
}

/**
 * The devices of an agent's or a session's access (`agent.devices:<id>`,
 * `session.devices:<id>`) that it works with right now: the ones it asks the owner to
 * take over first, then the ones it used since AgentPier started, the latest first.
 */
export function devicesInUse(access) {
  const used = (device) => (Number.isFinite(device.usedAt) ? device.usedAt : 0);
  return (Array.isArray(access?.devices) ? access.devices : [])
    .filter(
      (device) =>
        device &&
        typeof device.id === "string" &&
        (device.takeoverRequested === true || Number.isFinite(device.usedAt)),
    )
    .sort(
      (a, b) =>
        Number(b.takeoverRequested === true) - Number(a.takeoverRequested === true) ||
        used(b) - used(a),
    );
}

function creatorText(creator) {
  const { list: text } = copy;
  const name = String(creator?.name || creator?.id || "");
  // A creator that is gone and left no name: say so instead of an empty name.
  if (creator?.gone && !name && creator.kind === "agent") return text.creatorAgentGone;
  if (creator?.gone && !name && creator.kind === "session")
    return text.creatorSessionGone;
  const who =
    creator?.kind === "agent"
      ? text.creatorAgent(name)
      : creator?.kind === "session"
        ? text.creatorSession(name)
        : text.creatorOwner;
  return creator?.gone ? `${who} (${text.creatorGone})` : who;
}

/**
 * Where a phone `device` is and whether it is there: `{ place, tone, presenceText,
 * reason }`, the computer named from `bridges` (the topic `devices.bridges`) or the
 * device's own `place.name` ("iPhone on <Mac>" for an iPhone, `platform: "ios"`);
 * `reason` says why it is not there.
 */
export function phonePlace(device, bridges = []) {
  const { list: text } = copy;
  const id = device?.place?.id;
  const bridge = (Array.isArray(bridges) ? bridges : []).find((entry) => entry.id === id);
  const name = bridge?.name ?? device?.place?.name ?? "";
  const online = device?.presence?.online === true;
  const reason = online ? "" : (device?.presence?.reason ?? "DEVICE_BRIDGE_OFFLINE");
  const iphone = device?.platform === "ios";
  return {
    place: iphone
      ? name
        ? text.iphoneOn(name)
        : text.iphoneOnUnknown
      : name
        ? text.phoneOn(name)
        : text.phoneOnUnknown,
    tone: online ? "ok" : "idle",
    presenceText: online ? text.phoneStates.online : text.phoneStates.offline,
    reason: reason ? codeText(reason) : "",
  };
}

// A real phone of a paired computer (an Android phone, or an iPhone of a Mac): it is
// there or not, is never started, stopped, reset or deleted here, and is removed
// (forgotten) instead.
function phoneRowView(device, { bridges, time }) {
  const { list: text } = copy;
  const shown = phonePlace(device, bridges);
  const assigned = assignmentText(device.assignments);
  const used = userNames(device.recentUsers);
  const details = [
    shown.place,
    ...(assigned ? [assigned] : []),
    ...(device.hold && Number.isFinite(device.hold.until) && time
      ? [text.heldUntil(time(device.hold.until))]
      : device.held || device.hold
        ? [text.held]
        : []),
    ...(device.viewers > 0 ? [text.viewers(device.viewers)] : []),
    ...(used ? [text.recentUsers(used)] : []),
  ];
  return {
    tone: shown.tone,
    stateText: shown.presenceText,
    sub: details.join(" · "),
    details,
    note: shown.reason,
    alert: "",
    actions: [
      {
        kind: "remove",
        label: text.remove,
        name: text.removeNamed(device.name),
        disabled: false,
        hint: "",
      },
    ],
  };
}

/**
 * Whether `device` (of the device list or an agent's or a session's access) is for
 * use only: a phone, or a simulator AgentPier did not create (`owned: false`);
 * nobody resets or deletes it, and its grants never manage it.
 */
export const useOnly = (device) =>
  device?.kind === "phone" || (device?.kind === "simulator" && device.owned !== true);

// An iOS Simulator of a paired Mac: where it is and whether it is there, its state
// on the Mac, start and stop; erase and delete only for one AgentPier created, and
// Remove (forget) for one it found.
function simulatorRowView(device, { bridges, time }) {
  const { list: text } = copy;
  const id = device.place?.id;
  const bridge = (Array.isArray(bridges) ? bridges : []).find((entry) => entry.id === id);
  const mac = bridge?.name ?? device.place?.name ?? "";
  const reason = device.presence?.online === false ? device.presence.reason : null;
  const state = deviceStates.includes(device.state) ? device.state : "failed";
  const operation = Object.hasOwn(operations, device.operation ?? "")
    ? device.operation
    : null;
  const owned = device.owned === true;
  const assigned = assignmentText(device.assignments);
  const used = userNames(device.recentUsers);
  const details = [
    mac ? text.simulatorOn(mac) : text.simulatorOnUnknown,
    // One AgentPier created names who asked for it.
    owned ? creatorText(device.creator) : text.simulatorFound,
    ...(assigned ? [assigned] : []),
    ...(device.hold && Number.isFinite(device.hold.until) && time
      ? [text.heldUntil(time(device.hold.until))]
      : device.held || device.hold
        ? [text.held]
        : []),
    ...(device.viewers > 0 ? [text.viewers(device.viewers)] : []),
    ...(used ? [text.recentUsers(used)] : []),
  ];
  const busy = operation ? text.states[operations[operation]] : "";
  const away = reason ? codeText(reason) : "";
  const action = (kind, blocked = "") => ({
    kind,
    label: text[kind],
    name: text[`${kind}Named`](device.name),
    disabled: !!(busy || blocked),
    hint: busy || blocked,
  });
  const actions = [];
  if (slots.includes(state))
    actions.push(action("stop", state === "stopping" ? text.states.stopping : away));
  else actions.push(action("start", away));
  if (owned) actions.push(action("reset", away), action("delete", away));
  else actions.push({ ...action("remove"), disabled: !!busy });
  return {
    tone: operation ? "working" : reason ? "idle" : tones[state],
    stateText: operation
      ? text.states[operations[operation]]
      : reason
        ? text.simulatorAway
        : text.states[state],
    sub: details.join(" · "),
    details,
    note: away,
    alert:
      state === "failed" && !operation && !reason
        ? codeText(device.failure?.code, device.failure)
        : "",
    actions,
  };
}

/**
 * The view of one `device`: `{ tone, stateText, sub, details, note, alert, actions }`.
 * `details` are the lines under the name (creator, who it is assigned to, and for a
 * device that is not running its size on disk; `bytes(n)` formats the size; that the
 * owner holds it and until when, `time(ms)` formats the moment; how many views are
 * open; who used it recently) and `sub` the same in one line; `note` says what
 * an earlier system image means; `alert` is the failure in words. `actions` are
 * `{ kind: "start" | "stop" | "reset" | "delete", label, name, disabled, hint }`:
 * `name` labels the button for a screen reader, `hint` says why it is disabled. A
 * failed device whose process still lives (`device.live`, a stop that did not end
 * it) offers the stop again instead of a start, which could not work.
 * `availability` is the view's, `installation` the installation status (or null).
 * A phone (`kind: "phone"`, an iPhone too) shows where it is and whether it is
 * there or why not (`bridges`: the paired computers) and offers only `remove`. A simulator (`kind: "simulator"`)
 * names its Mac and whether AgentPier created it; one it created is erased and
 * deleted, one it found is removed (forgotten) instead.
 */
export function deviceRowView(
  device,
  { availability, installation = null, bytes, time = null, bridges = [] },
) {
  if (device.kind === "phone") return phoneRowView(device, { bridges, time });
  if (device.kind === "simulator") return simulatorRowView(device, { bridges, time });
  const { list: text } = copy;
  const state = deviceStates.includes(device.state) ? device.state : "failed";
  const operation = Object.hasOwn(operations, device.operation ?? "")
    ? device.operation
    : null;
  const unavailable = availability?.available
    ? ""
    : codeText(availability?.reason || "DEVICE_UNAVAILABLE");
  const assigned = assignmentText(device.assignments);
  const used = userNames(device.recentUsers);
  const details = [
    creatorText(device.creator),
    ...(assigned ? [assigned] : []),
    // The size is measured while a device is stopped: a device that runs has grown
    // since, so its last figure (a few kilobytes before the first start) is left out.
    ...(Number.isFinite(device.diskBytes) && bytes && !slots.includes(state)
      ? [text.size(bytes(device.diskBytes))]
      : []),
    // Who holds it and until when (`hold`; `held` alone from a server without it).
    ...(device.hold && Number.isFinite(device.hold.until) && time
      ? [text.heldUntil(time(device.hold.until))]
      : device.held || device.hold
        ? [text.held]
        : []),
    ...(device.viewers > 0 ? [text.viewers(device.viewers)] : []),
    ...(used ? [text.recentUsers(used)] : []),
  ];
  // A reset moves the device to the pinned image, which must be installed for it.
  const earlierImage = device.image?.current === false;
  const resetBlocked =
    earlierImage && !!installation && !pinnedImageInstalled(installation);
  const busy = operation ? text.states[operations[operation]] : "";
  const action = (kind, blocked = "") => ({
    kind,
    label: text[kind],
    name: text[`${kind}Named`](device.name),
    disabled: !!(busy || blocked),
    hint: busy || blocked,
  });
  const actions = [];
  const stuck = state === "failed" && device.live === true;
  if (["stopped", "failed"].includes(state) && !stuck)
    actions.push(action("start", unavailable));
  if (slots.includes(state) || stuck)
    actions.push(action("stop", state === "stopping" ? text.states.stopping : ""));
  actions.push(
    action("reset", unavailable || (resetBlocked ? text.imageOutdatedBlocked : "")),
    action("delete"),
  );
  return {
    tone: operation ? "working" : tones[state],
    stateText: operation ? text.states[operations[operation]] : text.states[state],
    sub: details.join(" · "),
    details,
    note: earlierImage
      ? resetBlocked
        ? text.imageOutdatedBlocked
        : text.imageOutdated
      : "",
    alert:
      state === "failed" && !operation
        ? codeText(device.failure?.code, device.failure)
        : "",
    actions,
  };
}

/**
 * Why no device can be created now, or "": the host, the installation, the limit.
 * The limit counts AgentPier's own emulators (`counts.total`), never phones.
 */
export function createBlocked(view) {
  if (!view.availability.available)
    return codeText(view.availability.reason || "DEVICE_UNAVAILABLE");
  const { maxDevices } = view.settings;
  const total = Number.isInteger(view.counts?.total)
    ? view.counts.total
    : view.devices.filter((device) => (device.kind ?? "emulator") === "emulator").length;
  return total >= maxDevices ? copy.list.createBlocked(maxDevices) : "";
}

/** The limits a draft holds, or null when they are out of range. */
export function readLimits({ maxDevices, maxRunning }) {
  const whole = (value, max) => Number.isInteger(value) && value >= 1 && value <= max;
  return whole(maxDevices, 20) && whole(maxRunning, 5)
    ? { maxDevices, maxRunning }
    : null;
}
