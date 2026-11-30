/*
 * What a device tool tells its caller when it refuses: one English sentence per
 * stable code that says what happened and what to do next. Coding agents read
 * English; the owner's texts for the same codes are in the web catalogs
 * (web/lib/i18n/<language>/devices.js).
 *
 * The same refusals reach a coding session (device-mcp.js) and an agent
 * (assistants/agent-devices.js); only the words for the caller and its tools differ
 * (AUDIENCES): a session has one tool per action, an agent one tool with an action.
 */
const call = (action) => `agentpier_device (action ${action})`;
/** What a sentence names per kind of caller. */
export const AUDIENCES = Object.freeze({
  session: Object.freeze({
    caller: "this session",
    list: "devices_list",
    start: "device_start",
    ui: "device_ui",
    key: "device_key",
    shell: "device_shell",
    logs: "device_logs",
    apps: "device_apps",
    files: "device_push/device_pull",
    openUrl: "device_open_url",
    launch: "device_app_launch",
    takeover: "device_request_takeover",
    folder: "your own working folder (a session's project folder or worktree)",
    eligible:
      "Android devices are available to the owner's own interactive coding sessions only.",
  }),
  agent: Object.freeze({
    caller: "this agent",
    list: call("list"),
    start: call("start"),
    ui: call("ui"),
    key: call("key"),
    shell: call("shell"),
    logs: call("logs"),
    apps: call("apps"),
    files: `${call("push")}/${call("pull")}`,
    openUrl: call("open_url"),
    launch: call("app_launch"),
    takeover: call("request_takeover"),
    folder: "your own workspace",
    eligible:
      "Android devices are available to the owner's own agents only: not to an agent of restricted users and not to an agent with its own Telegram bot for other people.",
  }),
});

const sentences = (w) => ({
  DEVICE_NOT_FOUND: `There is no such device. Call ${w.list} for the devices you may use.`,
  DEVICE_FORBIDDEN: `This device is not assigned to ${w.caller}, or the owner did not allow this action on it. Ask the owner to assign it in AgentPier (and to allow reset and delete, if that is what you need).`,
  DEVICE_CREATE_FORBIDDEN: `${w.caller[0].toUpperCase()}${w.caller.slice(1)} may not create devices. Ask the owner to allow it for ${w.caller} in AgentPier, or to assign an existing device.`,
  DEVICE_SESSION_INELIGIBLE: AUDIENCES.session.eligible,
  DEVICE_AGENT_INELIGIBLE: AUDIENCES.agent.eligible,
  DEVICE_RUN_FORBIDDEN:
    "Android devices are not available in this run: it works on content that is not the owner's own (a forwarded message, another person's or a member's message), or AgentPier cannot tell how the run started. Do not retry; tell the owner.",
  DEVICE_OWNER_TURN_REQUIRED:
    "Creating, resetting and deleting a device is possible only in a turn the owner started with a message of their own, not in a routine, a hook, a follow-up run or a delegated task. Do not retry; ask the owner to say so in the chat.",
  DEVICE_PULL_READONLY: `This run may not change files in the workspace, so a file cannot be copied from a device into it. Read the content with ${w.shell} (cat) instead.`,
  DEVICE_PASS_INVALID: `You can pass on only devices that are assigned to you or that you created, by their id or name from ${w.list}, and only while Android devices are available to you in this run.`,
  DEVICE_HELD:
    "The owner is using this device right now (they took it over); a call of yours that was running was ended. Do not retry now: you get a message when the owner hands the device back. Look at the screen again then.",
  DEVICE_BUSY:
    "The device is being reset or deleted, or is stopping. Try again in a moment.",
  DEVICE_NOT_RUNNING: `The device is not running. Start it with ${w.start}.`,
  DEVICE_NAME_INVALID: "A device name has 1 to 40 characters.",
  DEVICE_NAME_TAKEN: "Another device already has this name. Choose a different one.",
  DEVICE_NOT_SUPPORTED:
    "A phone, or a simulator that AgentPier did not create, cannot do this: it cannot be created, reset or deleted from here, and its grant is for use only. Use it as it is; ask the owner if it needs a reset.",
  DEVICE_LOCKED: `Nothing was tapped, swiped or typed: the phone is locked; ask the owner to unlock it, or wake it with ${w.key} and look at the screen again.`,
  DEVICE_KEY_NOT_SUPPORTED: KEY_WORDS.simulator,
  DEVICE_BRIDGE_OUTDATED:
    "The computer of this device runs an outdated device bridge, so the device cannot be used until the owner updates it. Tell the owner.",
  DEVICE_BRIDGE_UNPAIRED:
    "The computer of this device was unpaired, so the device is no longer one. Do not use it again.",
  DEVICE_BRIDGE_VERB_REFUSED:
    "The computer refused this request because a value in it is not allowed (a name, path, address or text). Check it and try again.",
  DEVICE_SIMULATOR_RUNTIME_MISSING:
    "This simulator cannot run: the iOS version it runs on is no longer installed on its Mac. Tell the owner.",
  DEVICE_CONTAINER_PATH_INVALID:
    "That path is not one inside the app's data container: it must stay inside the container (Documents/a.txt), without .., links or a folder at its end, and a file to read must be there.",
  DEVICE_FOLDER_TOO_MANY_FILES:
    "That folder has more files than one transfer takes. Send a smaller app, or zip it as an .ipa.",
  DEVICE_COMPUTER_REQUIRED:
    "Say on which computer the simulator is created: computer, the name or id of a paired Mac that can run iOS Simulators.",
  DEVICE_SIMULATOR_FAILED:
    "The simulator tool on the owner's Mac reported an error. Look at the device again, then try once more; if it keeps failing, tell the owner.",
  DEVICE_BRIDGE_SIMULATOR_APPS_OFF:
    "The owner turned off putting apps or files onto this Mac's simulators, so nothing was installed or copied. Launching installed apps, opening links and copying files off the device still work. Ask the owner to turn Simulator apps back on for that Mac (Devices › Computers).",
  DEVICE_SIMULATOR_NOT_OWNED:
    "This simulator is the owner's own, so it is never erased or deleted. Use it as it is, or create a simulator of your own.",
  DEVICE_SIMULATOR_MISSING:
    "This simulator no longer exists on its Mac (it was deleted there). Do not use it again; tell the owner.",
  DEVICE_APP_INVALID:
    "That is not an app the simulator can install: send one .app folder, a .zip with a single .app inside, or an .ipa built for the simulator.",
  DEVICE_APP_WRONG_PLATFORM:
    "That app was built for iPhones, not for the simulator. Build it with -sdk iphonesimulator (or -destination 'generic/platform=iOS Simulator') and install that build.",
  DEVICE_APP_NOT_INSTALLED:
    "That app is not installed on this device. Check the bundle id, or install the app first.",
  DEVICE_SIMULATOR_DRIVER_NOT_READY:
    "The Mac is still setting up or starting WebDriverAgent, which reads and operates this simulator's screen; its first start on a new simulator can take a few minutes. Screenshots, apps, files and logs work already. Try the screen again in a moment, and tell the owner if it keeps failing for several minutes.",
  DEVICE_SIMULATOR_DRIVER_IN_USE:
    "Another WebDriverAgent (for example the owner's Appium) runs on this simulator, so its screen cannot be read or operated now. Screenshots, apps, files and logs still work; ask the owner to stop it, or use another simulator.",
  DEVICE_SIMULATOR_DRIVER_FAILED:
    "WebDriverAgent could not do this on the simulator's screen (its reason is in the detail). Look at the screen again, then try once more.",
  DEVICE_BRIDGE_IOS_UNAVAILABLE:
    "The Mac this simulator belongs to cannot run simulators right now (its Xcode needs the owner). Tell the owner.",
  DEVICE_BRIDGE_PHONE_ADDED: `This phone is already a device. Call ${w.list} for the devices you may use.`,
  DEVICE_BRIDGE_PHONE_UNIDENTIFIED:
    "This phone reports no serial number of its own, or another phone at its computer reports the same one, so it cannot be a device. Ask the owner.",
  DEVICE_BRIDGE_SIMULATOR_ADDED: `This simulator is already a device. Call ${w.list} for the devices you may use.`,
  DEVICE_BRIDGE_SIMULATOR_NOT_FOUND:
    "The Mac does not list this simulator right now; it may have been deleted there. Ask the owner.",
  DEVICE_BRIDGE_PHONE_NOT_FOUND:
    "The phone's computer does not see this phone right now, or the phone has not allowed USB debugging there yet. Ask the owner.",
  DEVICE_BRIDGE_IPHONE_ADDED: `This iPhone is already a device. Call ${w.list} for the devices you may use.`,
  DEVICE_BRIDGE_IPHONE_NOT_FOUND:
    "The Mac does not see this iPhone right now. Ask the owner to plug it in and unlock it.",
  DEVICE_IPHONE_DRIVER_NOT_READY:
    "The Mac is still building or starting WebDriverAgent, which reads and operates this iPhone's screen (the detail says why: starting, automation, trust, or a build problem). Apps, files and logs work already, and an http or https link opens in Safari; a link of an app's own scheme needs the driver. Try the screen again in a moment, and tell the owner if it keeps failing.",
  DEVICE_IPHONE_DRIVER_IN_USE:
    "Another WebDriverAgent (for example the owner's Appium or Xcode tests) runs on this iPhone, so its screen cannot be read or operated now. Apps, files and logs still work; ask the owner to stop it.",
  DEVICE_IPHONE_DRIVER_FAILED:
    "WebDriverAgent could not do this on the iPhone's screen (its reason is in the detail). Look at the screen again, then try once more.",
  DEVICE_IPHONE_SCREEN_NEEDS_USB:
    "This iPhone reaches its Mac over the network only; its screen can be read and operated by cable only. Apps, files and logs still work. Ask the owner to plug it in.",
  DEVICE_IPHONE_FAILED:
    "Xcode's device tool (devicectl) on the owner's Mac reported an error for this iPhone (the detail says which). Look at the device again, then try once more; if it keeps failing, tell the owner.",
  DEVICE_APP_NOT_SIGNED_FOR_DEVICE:
    "That app is not signed for this iPhone, so the iPhone refused it. Build it with -sdk iphoneos and sign it with a development or ad hoc profile that includes this iPhone (Xcode's automatic signing does), then install that build. AgentPier does not sign apps.",
  DEVICE_APP_CONTAINER_UNAVAILABLE:
    "The iPhone does not open this app's files: an iPhone opens only the data of apps signed for development, not App Store apps. Use an app you built and installed for development.",
  DEVICE_BRIDGE_IPHONE_UNAVAILABLE:
    "The Mac this iPhone is plugged into cannot serve iPhones right now (its Xcode needs the owner). Tell the owner.",
  DEVICE_IPHONE_NEEDS_SIGNING:
    "This iPhone cannot be used now: its Mac has no paid Apple developer team chosen to sign with. Tell the owner.",
  DEVICE_BRIDGE_IPHONE_NOT_READY:
    "This iPhone is not ready to be a device yet (trust, Developer Mode, iOS 17 or the Mac's Apple team is missing). Ask the owner.",
  DEVICE_LIMIT_TOTAL:
    "The owner's limit of devices is reached. Delete a device of your own, or ask the owner.",
  DEVICE_LIMIT_RUNNING:
    "The limit of devices running at once is reached and every running device is in use. Stop a device you no longer need, or try again later.",
  DEVICE_UNAVAILABLE:
    "Android devices are not available on this host right now (not installed, being updated, or AgentPier is stopping).",
  DEVICE_IMAGE_MISSING:
    "The system image this device needs is not installed. The owner has to update the Android components in AgentPier.",
  DEVICE_DISK_SPACE:
    "There is too little free disk space on the host for another device.",
  DEVICE_INPUT_INVALID: "An argument is missing or malformed.",
  DEVICE_TEXT_UNSUPPORTED: `This text cannot be typed: it contains control characters other than a line break and a tab (or half a surrogate pair). Remove them; press keys such as escape or delete with ${w.key}.`,
  DEVICE_TEXT_COMPONENT_MISSING: `Text beyond printable ASCII (umlauts, accents, other scripts, emoji, line breaks, tabs) needs a component that is not installed on this host yet. Nothing was typed. Tell the owner to update the Android components in AgentPier under Devices; until then type printable ASCII only and press enter with ${w.key}.`,
  DEVICE_TEXT_TOO_LONG: `This text is too long to type as keys: at most 2000 characters of printable ASCII per call, as long as a component is not installed on this host. Nothing was typed. Send the text in parts of up to 2000 characters, or tell the owner to update the Android components in AgentPier under Devices.`,
  DEVICE_TEXT_UNCERTAIN: `The device did not confirm the text, so it may have arrived in full, in part or not at all. Look at the screen with ${w.ui} before you type again, and type only what is missing.`,
  DEVICE_HELPER_FAILED: `AgentPier's helper on the device did not start or stopped, so nothing was typed. Try again; if it keeps failing, stop the device and start it again.`,
  DEVICE_HELPER_TIMEOUT: `AgentPier's helper on the device did not start in time, so nothing was typed. Try again.`,
  DEVICE_ELEMENT_STALE: `This element number is not from a current overview of this device: none was taken yet, the number is not in it, or the device was restarted or reset since. Call ${w.ui} again and use a number from its result.`,
  DEVICE_PATH_OUTSIDE: `The path on the host must lie inside ${w.folder}, and must not be a link out of it or a file with several names.`,
  DEVICE_PULL_SANDBOXED: `A sandboxed session cannot copy files from a device into its working folder: AgentPier runs outside the sandbox and cannot tell whether the sandbox lets this session write there. Read the content with ${w.shell} (cat) and write the file yourself.`,
  DEVICE_TRANSFER_UNAVAILABLE:
    "AgentPier could not prepare the file transfer in its own data folder (it cannot write there). This is not about your path; tell the owner.",
  DEVICE_FILE_NOT_FOUND: "There is no regular file at that path.",
  DEVICE_FILE_TOO_LARGE: "The file is larger than the limit for this action.",
  DEVICE_COMMAND_FAILED: "The device refused this.",
  DEVICE_SCREEN_UNAVAILABLE:
    "The device did not deliver its screen. Wait a moment and try again; a screen that keeps animating can block the overview.",
  DEVICE_CALL_TIMEOUT:
    "The call took too long and was ended. If the device was still starting, it goes on booting: try again in a moment.",
  DEVICE_ADB_TIMEOUT: "The device did not answer within the time limit of this call.",
  DEVICE_ADB_FAILED:
    "AgentPier could not reach the device through adb. Stop the device and start it again.",
  DEVICE_ADB_CANCELLED: "The call was cancelled.",
  DEVICE_BOOT_TIMEOUT:
    "The device did not finish booting. Start it again; if it keeps failing, it needs a reset.",
  DEVICE_EXITED: "The emulator ended unexpectedly. Start the device again.",
  DEVICE_PORTS_BUSY:
    "The host's ports for devices are in use by another program. The owner has to free them.",
  DEVICE_START_FAILED: "The device could not be started. Try again.",
  DEVICE_START_CANCELLED: "The start was cancelled because the device was stopped.",
  DEVICE_STOP_FAILED: "The device did not stop. Try again.",
});
// DEVICE_UNAVAILABLE of a phone of a device bridge, by its `reason`: the computer
// it is plugged into is away, or the phone is.
const phoneAway = (w) => ({
  DEVICE_BRIDGE_OFFLINE: `This phone is not reachable: the computer it is connected to is not connected to AgentPier right now (asleep, off its network, or its bridge stopped). A call that was running was ended. Do not retry at once: call ${w.list} again in a while to see whether it is back, or tell the owner.`,
  DEVICE_SIMULATOR_MISSING:
    "This simulator no longer exists on its Mac (it was deleted there). Do not use it again; tell the owner.",
  DEVICE_SIMULATOR_RUNTIME_MISSING:
    "This simulator cannot run: the iOS version it runs on is no longer installed on its Mac. Tell the owner.",
  DEVICE_BRIDGE_IOS_UNAVAILABLE:
    "The Mac this simulator belongs to cannot run simulators right now (its Xcode needs the owner). Tell the owner.",
  DEVICE_PHONE_DISCONNECTED: `This phone is not reachable: its computer is online but does not see the phone (unplugged, or wireless debugging dropped). Do not retry at once: call ${w.list} again in a while, or ask the owner to plug it in.`,
  DEVICE_PHONE_AMBIGUOUS:
    "This phone cannot be used now: another phone at its computer reports the same serial number, so the two cannot be told apart. Tell the owner to connect only one of them.",
  DEVICE_PHONE_UNAUTHORIZED:
    "This phone has not allowed USB debugging for its computer. Ask the owner to unlock the phone and confirm the prompt; nothing works on it until then.",
  DEVICE_BRIDGE_ADB_UNAVAILABLE:
    "adb cannot run on the computer this phone is connected to, so the phone cannot be used now. Tell the owner.",
  DEVICE_BRIDGE_OUTDATED:
    "The computer this phone is connected to runs an outdated device bridge, so the phone cannot be used until the owner updates it. Tell the owner.",
  DEVICE_BRIDGE_UNPAIRED:
    "The computer this phone was connected to was unpaired, so the phone is no longer a device. Do not use it again.",
  DEVICE_BRIDGE_IPHONE_UNAVAILABLE:
    "The Mac this iPhone is plugged into cannot serve iPhones right now (its Xcode needs the owner). Tell the owner.",
  DEVICE_IPHONE_NEEDS_SIGNING:
    "This iPhone cannot be used now: its Mac has no paid Apple developer team chosen to sign with. Tell the owner.",
  DEVICE_IPHONE_DISCONNECTED: `This iPhone is not reachable: its Mac is online but does not see the iPhone (unplugged, or off the Mac's network). Do not retry at once: call ${w.list} again in a while, or ask the owner to plug it in.`,
  DEVICE_IPHONE_UNPAIRED:
    "This iPhone no longer trusts its Mac. Ask the owner to unlock it and tap Trust; nothing works on it until then.",
  DEVICE_IPHONE_DEVELOPER_MODE_OFF:
    "Developer Mode is off on this iPhone, so it cannot be used. Tell the owner.",
  DEVICE_IPHONE_PREPARING: `The Mac is preparing this iPhone for development. Call ${w.list} again in a moment.`,
  DEVICE_IPHONE_OS_TOO_OLD:
    "This iPhone runs an iOS older than 17, which AgentPier cannot use. Tell the owner.",
});
// DEVICE_UNAVAILABLE of a simulator of a paired Mac, where its words differ from a
// phone's (the refusal's `deviceKind`, device-actions.js).
const simulatorAway = (w) => ({
  DEVICE_BRIDGE_OFFLINE: `This simulator is not reachable: the Mac it runs on is not connected to AgentPier right now (asleep, off its network, or its bridge stopped). A call that was running was ended. Do not retry at once: call ${w.list} again in a while to see whether it is back, or tell the owner.`,
  DEVICE_BRIDGE_OUTDATED:
    "The Mac this simulator runs on has an outdated device bridge, so the simulator cannot be used until the owner updates it. Tell the owner.",
  DEVICE_BRIDGE_UNPAIRED:
    "The Mac this simulator ran on was unpaired, so the simulator is no longer a device. Do not use it again.",
});
// What differs for an iOS Simulator (a refusal's `platform: "ios"`, or its
// `deviceKind: "simulator"`, device-actions.js).
const iosWords = (w) => ({
  DEVICE_TEXT_UNSUPPORTED:
    "This text cannot be typed: it contains control characters other than a line break and a tab (or half a surrogate pair). Remove them; nothing was typed.",
  DEVICE_TEXT_TOO_LONG:
    "This text is too long to type on an iOS Simulator within one call (it types about 20 characters a second). Nothing was typed. Send it in parts.",
  DEVICE_PULL_SANDBOXED: `A sandboxed session cannot copy files from a device into its working folder: AgentPier runs outside the sandbox and cannot tell whether the sandbox lets this session write there. A simulator has no shell to read the file with; ask the owner, or use ${w.logs} for what the app logs.`,
});
// What differs for an iPhone (a refusal's `deviceKind: "iphone"`, device-actions.js),
// on top of iOS's words.
const iphoneWords = (w) => ({
  DEVICE_TEXT_TOO_LONG:
    "This text is too long to type on an iPhone within one call (it types about 20 characters a second). Nothing was typed. Send it in parts.",
  DEVICE_PULL_SANDBOXED: `A sandboxed session cannot copy files from a device into its working folder: AgentPier runs outside the sandbox and cannot tell whether the sandbox lets this session write there. An iPhone has no shell to read the file with; ask the owner, or use ${w.logs} for what the app logs.`,
  DEVICE_LOCKED: `Nothing was done: the iPhone is locked, and AgentPier cannot enter its passcode. This can also follow the passcode prompt iOS shows at the UI driver's first start. Ask the owner to unlock it on the phone (${w.takeover}); ${w.key} home unlocks only an iPhone without a passcode. Look at the screen again afterwards.`,
});
// DEVICE_IPHONE_DRIVER_NOT_READY "starting": at the runner's first start after an
// install, iOS asks for the passcode to enable UI automation, and the start waits.
const IPHONE_DRIVER_STARTING =
  "The Mac is still starting WebDriverAgent, which reads and operates this iPhone's screen. At its first start (and after it is reinstalled) the iPhone asks for its passcode to allow UI automation, and only the owner can enter it. Apps, files and logs work already. Ask the owner to enter the passcode on the iPhone if it asks, then try the screen again in a moment.";
// What an iPhone says of an app it cannot take, whatever the code's simulator words.
const IPHONE_APP = {
  DEVICE_APP_WRONG_PLATFORM:
    "That app was not built for iPhones (a simulator build?), so nothing was installed. Build it with -sdk iphoneos, sign it with a development or ad hoc profile that includes this iPhone, and install that build. AgentPier does not sign apps.",
  DEVICE_APP_INVALID:
    "That is not an app the iPhone can install: send one .app folder, a .zip with a single .app inside, or an .ipa, built with -sdk iphoneos and signed for this iPhone.",
};
// A screenshot larger than the limit even as a JPEG: nothing to wait for.
const TOO_LARGE = (w) =>
  `The screenshot is larger than the limit, even as a JPEG. Read the screen with ${w.ui} instead.`;
// DEVICE_KEY_NOT_SUPPORTED by the device that lacks the key.
const KEY_WORDS = Object.freeze({
  simulator:
    "An iOS Simulator has no such key; nothing was pressed. It has home, power (locks it), enter, tab and delete.",
  iphone:
    "An iPhone has no such key here; nothing was pressed. It has home, volume_up, volume_down, enter, tab and delete.",
  "iphone-lock":
    "AgentPier never presses an iPhone's side button (power): a locked iPhone with a passcode could not be unlocked again, the passcode being the owner's alone. Nothing was pressed; it has home, volume_up, volume_down, enter, tab and delete.",
});
// DEVICE_NOT_SUPPORTED by its `action`, where it is not what a phone cannot do.
const unsupported = (w) => ({
  "shell-ios": `iOS has no shell. Use ${w.logs} (logs and crashes), ${w.apps}, ${w.files} (an app's files), ${w.openUrl} or ${w.launch}.`,
});
// What a phone or a found simulator cannot do; any other action has a generic
// sentence, and one an iOS device lacks a handler for says so.
const phoneActions = new Set(["create", "reset", "delete"]);
const IOS_MISSING = "This tool is not available on iOS simulators yet.";
const NOT_SUPPORTED = "This device does not support this action.";
const unsupportedActions = Object.fromEntries(
  Object.keys(AUDIENCES).map((name) => [name, unsupported(AUDIENCES[name])]),
);
const phoneReasons = Object.fromEntries(
  Object.keys(AUDIENCES).map((name) => [name, phoneAway(AUDIENCES[name])]),
);
const iosTexts = Object.fromEntries(
  Object.keys(AUDIENCES).map((name) => [name, iosWords(AUDIENCES[name])]),
);
const iphoneTexts = Object.fromEntries(
  Object.keys(AUDIENCES).map((name) => [
    name,
    { ...iosWords(AUDIENCES[name]), ...iphoneWords(AUDIENCES[name]), ...IPHONE_APP },
  ]),
);
const simulatorReasons = Object.fromEntries(
  Object.keys(AUDIENCES).map((name) => [
    name,
    { ...phoneAway(AUDIENCES[name]), ...simulatorAway(AUDIENCES[name]) },
  ]),
);
const byAudience = Object.fromEntries(
  Object.entries(AUDIENCES).map(([name, words]) => [name, sentences(words)]),
);
const messages = byAudience.session;

const megabytes = (bytes) => `${Math.round(bytes / 2 ** 20)} MB`;

/**
 * DEVICE_HELD for a caller whose run is over when the device is back (`note:
 * false` on the refusal; assistants/agent-devices.js): nothing tells it.
 */
export const HELD_WITHOUT_NOTE =
  "The owner is using this device right now (they took it over); a call of yours that was running was ended. Do not retry: this run gets no message when the owner hands the device back. Finish without the device and say so in your result.";

/** Whether `code` is a stable code of the device feature. */
export const deviceCode = (code) =>
  typeof code === "string" && /^DEVICES?_[A-Z0-9_]+$/.test(code);

/**
 * The sentence for the refusal `error` (its `code`, and the `detail`, `limit` or
 * `reason` it carries), in the words of `audience` ("session" or "agent"). A code
 * without a sentence of its own names itself.
 */
export function deviceToolMessage(error, audience = "session") {
  const code = error?.code;
  const texts = Object.hasOwn(byAudience, audience) ? byAudience[audience] : messages;
  const reasons = error?.deviceKind === "simulator" ? simulatorReasons : phoneReasons;
  const away = Object.hasOwn(reasons, audience) ? reasons[audience] : reasons.session;
  const actions = unsupportedActions[audience] ?? unsupportedActions.session;
  const ios =
    error?.deviceKind === "iphone"
      ? (iphoneTexts[audience] ?? iphoneTexts.session)
      : error?.platform === "ios" || error?.deviceKind === "simulator"
        ? (iosTexts[audience] ?? iosTexts.session)
        : {};
  const known = Object.hasOwn(ios, code ?? "")
    ? ios[code]
    : code === "DEVICE_SCREEN_UNAVAILABLE" && error?.tooLarge === true
      ? TOO_LARGE(AUDIENCES[audience] ?? AUDIENCES.session)
      : code === "DEVICE_KEY_NOT_SUPPORTED" && error?.deviceKind === "iphone"
        ? KEY_WORDS[error.reason === "iphone-lock" ? "iphone-lock" : "iphone"]
        : code === "DEVICE_IPHONE_DRIVER_NOT_READY" && error.detail === "starting"
          ? IPHONE_DRIVER_STARTING
          : code === "DEVICE_HELD" && error.note === false
            ? HELD_WITHOUT_NOTE
            : code === "DEVICE_NOT_SUPPORTED" && typeof error?.action === "string"
              ? Object.hasOwn(actions, error.action)
                ? actions[error.action]
                : error.action.endsWith("-ios")
                  ? IOS_MISSING
                  : phoneActions.has(error.action)
                    ? texts[code]
                    : NOT_SUPPORTED
              : code === "DEVICE_UNAVAILABLE" && Object.hasOwn(away, error?.reason ?? "")
                ? away[error.reason]
                : Object.hasOwn(texts, code)
                  ? texts[code]
                  : null;
  const base =
    known ?? `The device call was refused (${deviceCode(code) ? code : "UNKNOWN"}).`;
  const extra = [
    code === "DEVICE_KEY_NOT_SUPPORTED" &&
      error.key === "back" &&
      "For back, swipe from the left edge of the screen to the right instead (most apps go back that way), or tap the app's own back button.",
    code === "DEVICE_COMPUTER_REQUIRED" &&
      Array.isArray(error.computers) &&
      (error.computers.length
        ? `Paired Macs that can: ${error.computers
            .map((entry) =>
              entry && typeof entry === "object"
                ? `${JSON.stringify(String(entry.name))} (id ${String(entry.id)})`
                : JSON.stringify(String(entry)),
            )
            .join(", ")}. Two of the same name are told apart by their id.`
        : "No paired Mac can run iOS Simulators right now; tell the owner."),
    typeof error?.limit === "number" && `The limit is ${megabytes(error.limit)}.`,
    typeof error?.maxCharacters === "number" &&
      `At most ${error.maxCharacters} characters per call.`,
    typeof error?.entries === "number" && `At most ${error.entries} files.`,
    typeof error?.detail === "string" && error.detail && `Detail: ${error.detail}`,
    deviceCode(error?.reason) && `Reason: ${error.reason}.`,
  ].filter(Boolean);
  return [base, ...extra].join(" ");
}

/** The codes that have a sentence of their own. */
export const messageCodes = Object.freeze(Object.keys(messages));
