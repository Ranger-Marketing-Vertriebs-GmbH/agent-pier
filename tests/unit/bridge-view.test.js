import test from "node:test";
import assert from "node:assert/strict";
import { setLanguage, withLanguage } from "../../web/lib/i18n/index.js";
import {
  addressLabel,
  bridgeProblemText,
  bridgeRowView,
  bridgeStatus,
  countdown,
  defaultPhoneName,
  foundPhoneView,
  pairCommand,
  pairingState,
  pairSteps,
  plainHttp,
  updateLabel,
  validBridges,
} from "../../web/features/devices/bridges/bridge-view.js";
import {
  SIMULATOR_APPS_OFF_COMMAND,
  SIMULATOR_APPS_ON_COMMAND,
  creatableMacs,
  firstAddableSimulator,
  foundSimulatorView,
  iosRowView,
  iosStatus,
  simulatorChoices,
  createTarget,
  unpairSimulators,
} from "../../web/features/devices/bridges/simulator-view.js";
import {
  IOS_PROBLEMS,
  WDA_PROBLEMS,
} from "../../server/features/device-bridges/bridge-hello.js";
import { androidManifest } from "../../server/features/devices/android-manifest.js";
import { liveTopics } from "../../web/lib/live/live-topics.js";
import * as de from "../../web/lib/i18n/de/devices.js";
import * as en from "../../web/lib/i18n/en/devices.js";

setLanguage("en");

// A bridge as GET /api/devices/bridges reports it (bridge-hub.js view()).
const bridge = (patch = {}) => ({
  id: "b-000000000001",
  name: "Studio Mac",
  online: true,
  createdAt: 1795000000000,
  lastSeenAt: 1795000100000,
  os: "darwin",
  arch: "arm64",
  node: "24.22.1",
  protocol: { major: 1, supported: true, outdated: false },
  capabilities: { android: { adb: "bundled", problem: null } },
  autoUpdate: true,
  update: { state: "current", hash: "a", target: "a", failedHash: null, problem: null },
  found: [],
  ...patch,
});
const kinds = (shown) => shown.actions.map((action) => action.kind);

test("the topic and its route are known, and other shapes are not shown", () => {
  assert.equal(liveTopics["devices.bridges"].path(), "/devices/bridges");
  assert.ok(validBridges({ bridges: [bridge()], codes: [], kit: null }));
  for (const value of [null, {}, { bridges: [] }, { bridges: [{ id: 1 }], codes: [] }])
    assert.equal(validBridges(value), false);
});

test("a bridge is online, offline or needs an update of its protocol", () => {
  assert.equal(bridgeStatus(bridge()), "online");
  assert.equal(bridgeStatus(bridge({ online: false })), "offline");
  assert.equal(
    bridgeStatus(bridge({ protocol: { major: 0, supported: false, outdated: true } })),
    "needs-update",
  );
  const online = bridgeRowView(bridge());
  assert.equal(online.stateText, "Connected");
  assert.equal(online.tone, "ok");
  assert.equal(online.sub, "macOS (arm64) · Node.js 24.22.1");
  assert.equal(online.update, "Bridge up to date");
  assert.deepEqual(kinds(online), ["rename", "unpair"]);
  const away = bridgeRowView(bridge({ online: false, os: "linux", arch: "x64" }), {
    time: () => "today 10:00",
  });
  assert.equal(away.stateText, "Offline");
  assert.equal(away.sub, "Linux (x64) · Node.js 24.22.1 · Last seen today 10:00");
  const old = bridgeRowView(
    bridge({ protocol: { major: 0, supported: false, outdated: true } }),
  );
  assert.equal(old.stateText, "Needs update");
  assert.equal(old.outdated, en.devicesCopy.codes.DEVICE_BRIDGE_OUTDATED);
  assert.equal(old.update, "");
  const fresh = bridgeRowView(
    bridge({ online: false, lastSeenAt: null, os: null, node: null }),
  );
  assert.equal(fresh.sub, "Not connected yet");
});

test("adb problems are said in words, a download in progress as a note", () => {
  const version = androidManifest.platformTools.version;
  const terms = bridgeRowView(
    bridge({
      capabilities: { android: { adb: null, problem: "ADB_TERMS_NOT_ACCEPTED" } },
    }),
  );
  assert.equal(terms.problem, en.devicesCopy.adbProblems.ADB_TERMS_NOT_ACCEPTED(version));
  assert.match(terms.problem, /--accept-android-terms/);
  assert.equal(terms.note, "");
  const downloading = bridgeRowView(
    bridge({ capabilities: { android: { adb: null, problem: "ADB_DOWNLOADING" } } }),
  );
  assert.equal(downloading.problem, "");
  assert.equal(downloading.note, en.devicesCopy.adbProblems.ADB_DOWNLOADING);
  // macOS's Local Network permission, from the bridge itself.
  assert.match(bridgeProblemText("LOCAL_NETWORK_BLOCKED"), /Local Network/);
  assert.match(
    withLanguage("de", () => bridgeProblemText("LOCAL_NETWORK_BLOCKED")),
    /Lokales Netzwerk/,
  );
  assert.equal(
    bridgeProblemText("ADB_SOMETHING_NEW"),
    "Something went wrong (ADB_SOMETHING_NEW).",
  );
  // Every problem has a text in both languages.
  assert.deepEqual(
    Object.keys(de.devicesCopy.adbProblems).sort(),
    Object.keys(en.devicesCopy.adbProblems).sort(),
  );
});

test("the update state decides the update line and Update now", () => {
  const view = (update, patch = {}) => bridgeRowView(bridge({ update, ...patch }));
  const state = (name, extra = {}) => ({
    state: name,
    hash: "a",
    target: "b",
    failedHash: null,
    problem: null,
    ...extra,
  });
  assert.equal(view(state("updating")).update, "Updating the bridge …");
  assert.deepEqual(kinds(view(state("updating"))), ["rename", "unpair"]);
  // Auto-update off: available, and the owner may update it now.
  const manual = view(state("manual"), { autoUpdate: false });
  assert.match(manual.update, /Automatic updates are off/);
  assert.deepEqual(kinds(manual), ["update", "rename", "unpair"]);
  const waiting = view(state("outdated"));
  assert.match(waiting.update, /waiting until no phone/);
  assert.deepEqual(kinds(waiting), ["update", "rename", "unpair"]);
  // A failed version is tried again only behind a confirmation (retry → force).
  const failed = view(state("failed", { failedHash: "b" }));
  assert.equal(failed.updateTone, "error");
  assert.deepEqual(kinds(failed), ["retry", "rename", "unpair"]);
  // Offline: nothing to update now.
  assert.deepEqual(kinds(view(state("manual"), { online: false })), ["rename", "unpair"]);
  // A refusal says more than the state.
  assert.equal(
    updateLabel(state("outdated", { problem: "DEVICE_BRIDGE_UPDATE_DOWNLOAD" })),
    en.devicesCopy.codes.DEVICE_BRIDGE_UPDATE_DOWNLOAD,
  );
  assert.equal(updateLabel(null), "");
  // Its own Node that could not be installed, or that failed and was rolled back:
  // the bridge's version is current, and the state is "failed" for the Node alone.
  const nodeState = (extra) =>
    state("failed", { target: "a", nodeTarget: "26.12.1", node: "26.10.0", ...extra });
  const refused = view(
    nodeState({
      nodeRefused: { version: "26.12.1", code: "DEVICE_BRIDGE_UPDATE_NODE_BROKEN" },
    }),
  );
  assert.equal(
    refused.update,
    `Node.js 26.12.1 could not be installed on this computer. ${en.devicesCopy.codes.DEVICE_BRIDGE_UPDATE_NODE_BROKEN}`,
  );
  assert.equal(refused.updateTone, "error");
  assert.deepEqual(kinds(refused), ["retry", "rename", "unpair"]);
  assert.equal(
    view(nodeState({ failedNode: "26.12.1" })).update,
    "Node.js 26.12.1 failed on this computer and was rolled back to Node.js 26.10.0.",
  );
  // Both the bridge's version and its Node failed: both are said.
  const both = view(nodeState({ target: "b", failedHash: "b", failedNode: "26.12.1" }));
  assert.match(both.update, /^The last bridge update failed/);
  assert.match(both.update, /Node\.js 26\.12\.1 failed on this computer/);
  // A Node refusal of an earlier pin is history: not said once the pin moved on.
  assert.equal(
    view(
      state("current", {
        target: "a",
        nodeTarget: "26.12.1",
        node: "26.12.1",
        nodeRefused: { version: "26.10.0", code: "DEVICE_BRIDGE_UPDATE_NODE_BROKEN" },
      }),
    ).update,
    "Bridge up to date",
  );
  assert.match(
    withLanguage("de", () =>
      updateLabel(
        nodeState({
          nodeRefused: { version: "26.12.1", code: "DEVICE_BRIDGE_UPDATE_NODE_DOWNLOAD" },
        }),
      ),
    ),
    /^Node\.js 26\.12\.1 ließ sich auf diesem Computer nicht installieren\./,
  );
  assert.equal(updateLabel({ state: null }), "");
});

test("found phones: only a ready one that is not added can be added", () => {
  const phone = (patch = {}) => ({
    identity: "4A1B",
    state: "device",
    model: "Pixel 9 Pro XL",
    manufacturer: "Google",
    android: "16",
    sdk: 36,
    transport: "usb",
    transports: ["usb", "wifi"],
    deviceId: null,
    ...patch,
  });
  const ready = foundPhoneView(phone());
  assert.equal(ready.label, "Google Pixel 9 Pro XL");
  assert.equal(ready.sub, "Android 16 · USB + Wi-Fi");
  assert.equal(ready.addable, true);
  assert.equal(ready.reason, "");
  assert.equal(defaultPhoneName(phone()), "Pixel 9 Pro XL");
  const added = foundPhoneView(phone({ deviceId: "d-0000000000a1" }), [
    { id: "d-0000000000a1", name: "Test Pixel" },
  ]);
  assert.equal(added.addable, false);
  assert.equal(added.added, "Added as Test Pixel");
  for (const state of ["unauthorized", "offline", "unidentified", "ambiguous"]) {
    const shown = foundPhoneView(phone({ state, model: "", manufacturer: "" }));
    assert.equal(shown.addable, false, state);
    assert.equal(shown.reason, en.devicesCopy.bridges.found.reasons[state], state);
    assert.equal(shown.label, "4A1B", state);
  }
  assert.match(
    foundPhoneView(phone({ state: "unauthorized" })).reason,
    /Allow USB debugging/,
  );
});

test("a pairing waits, is paired, connected or expired, and counts down", () => {
  const made = { id: "p-00000001", expiresAt: 1_000_600_000 };
  const now = 1_000_000_000;
  const code = (patch = {}) => ({
    id: made.id,
    expiresAt: made.expiresAt,
    claimedBy: null,
    ...patch,
  });
  assert.equal(pairingState([code()], made, [], { now }).state, "waiting");
  // Not listed yet: just made.
  assert.equal(pairingState([], made, [], { now, listed: false }).state, "waiting");
  // Listed before and gone now: it ran out, or AgentPier restarted.
  assert.equal(pairingState([], made, [], { now }).state, "expired");
  assert.equal(
    pairingState([code()], made, [], { now: made.expiresAt }).state,
    "expired",
  );
  const claimed = [code({ claimedBy: "b-000000000001" })];
  const paired = pairingState(claimed, made, [bridge({ online: false })], { now });
  assert.equal(paired.state, "paired");
  assert.equal(paired.bridge.name, "Studio Mac");
  assert.equal(pairingState(claimed, made, [bridge()], { now }).state, "connected");
  // A claimed code past its expiry still says what happened.
  assert.equal(
    pairingState(claimed, made, [bridge()], { now: made.expiresAt + 1 }).state,
    "connected",
  );
  // Once claimed, it follows that bridge even after the topic prunes the code.
  const followed = pairingState([], made, [bridge()], {
    now: made.expiresAt + 700_000,
    claimed: "b-000000000001",
  });
  assert.equal(followed.state, "connected");
  assert.equal(followed.claimedBy, "b-000000000001");
  assert.equal(paired.claimedBy, "b-000000000001");
  // The local deadline (made on receipt from expiresInMs) decides, not the server's
  // expiresAt read with a skewed browser clock.
  const skewed = { id: made.id, expiresAt: now - 3_600_000, deadline: now + 60_000 };
  assert.equal(
    pairingState([code({ expiresAt: skewed.expiresAt })], skewed, [], { now }).state,
    "waiting",
  );
  assert.equal(countdown(made.expiresAt, now), "10:00");
  assert.equal(countdown(made.expiresAt, made.expiresAt - 61_000), "1:01");
  assert.equal(countdown(made.expiresAt, made.expiresAt + 5), "0:00");
});

test("the command carries the plain-HTTP consent from the server and Google's terms from the dialog", () => {
  const lan = {
    url: "http://192.168.1.20:4380",
    via: "network",
    command:
      "curl -fsSL http://192.168.1.20:4380/bridge/install.sh | sh -s -- --pair ABCD2345 --accept-plain-http",
  };
  const tailnet = {
    url: "https://host.tail1.ts.net",
    via: "tailscale",
    command:
      "curl -fsSL https://host.tail1.ts.net/bridge/install.sh | sh -s -- --pair ABCD2345",
  };
  const local = { url: "http://127.0.0.1:4380", via: "local", command: "x" };
  assert.equal(plainHttp(lan), true);
  assert.equal(plainHttp(tailnet), false);
  assert.equal(plainHttp(local), false);
  assert.equal(addressLabel(lan), "LAN (plain HTTP)");
  assert.equal(addressLabel(tailnet), "Tailscale");
  assert.equal(addressLabel(local), "This computer");
  assert.equal(
    withLanguage("de", () => addressLabel(local)),
    "Dieser Computer",
  );
  assert.equal(pairCommand(tailnet), tailnet.command);
  assert.equal(
    pairCommand(lan, { terms: true }),
    `${lan.command} --accept-android-terms`,
  );
  const steps = pairSteps(lan, "ABCD2345", { terms: true });
  assert.equal(steps.length, 3);
  assert.match(
    steps[0],
    /^curl -fsSL http:\/\/192\.168\.1\.20:4380\/bridge\/install\.sh -o /,
  );
  assert.equal(
    steps[2],
    "~/.local/bin/agentpier-device-bridge pair ABCD2345 --url http://192.168.1.20:4380 --accept-plain-http --accept-android-terms",
  );
  assert.doesNotMatch(pairSteps(tailnet, "ABCD2345")[2], /--accept/);
});

test("the computer's name limit is the server's: 1 to 64 characters", async () => {
  const { bridgeName } =
    await import("../../server/features/device-bridges/bridge-store.js");
  assert.equal(bridgeName("x".repeat(64)).length, 64);
  assert.throws(() => bridgeName("x".repeat(65)));
  for (const catalog of [en.devicesCopy, de.devicesCopy]) {
    assert.match(catalog.codes.DEVICE_BRIDGE_NAME_INVALID, /\b64\b/);
    assert.match(catalog.bridges.renameDialog.hint, /\b64\b/);
  }
});

// A Mac's iOS capability as bridge-hello.js keeps it.
const ios = (patch = {}) => ({
  xcode: { version: "26.6", build: "17F113" },
  runtimes: [
    {
      id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
      name: "iOS 26.5",
      version: "26.5",
    },
  ],
  deviceTypes: [
    {
      id: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro",
      name: "iPad Pro",
      family: "iPad",
    },
    {
      id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
      name: "iPhone 17",
      family: "iPhone",
    },
  ],
  wda: { version: "16.15.3", state: "ready", problem: null },
  apps: true,
  problem: null,
  ...patch,
});
const mac = (capability = ios(), patch = {}) =>
  bridge({
    capabilities: { android: { adb: null, problem: null }, "ios-simulator": capability },
    ...patch,
  });
const found = (patch = {}) => ({
  udid: "5A1E0000-0000-4000-8000-0000000000B7",
  name: "iPhone 17",
  state: "booted",
  available: true,
  runtime: { id: "com.apple.CoreSimulator.SimRuntime.iOS-26-5", name: "iOS 26.5" },
  deviceType: {
    id: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
    name: "iPhone 17",
  },
  created: false,
  deviceId: null,
  ...patch,
});
const simulatorDevice = (patch = {}) => ({
  id: "d-1",
  name: "Test iPhone",
  kind: "simulator",
  owned: true,
  state: "stopped",
  place: { kind: "bridge", id: "b-000000000001", name: "Studio Mac" },
  ...patch,
});

test("each iOS problem code has a DE and EN line", () => {
  for (const code of [...IOS_PROBLEMS, ...WDA_PROBLEMS]) {
    const where = IOS_PROBLEMS.includes(code) ? "problems" : "wda";
    for (const catalog of [de, en]) {
      const text = catalog.devicesCopy.bridges.ios[where][code];
      assert.equal(typeof text, "string", code);
      assert.ok(text.length > 10, code);
    }
  }
  const shown = iosRowView(mac(ios({ problem: "XCODE_MISSING", xcode: null })));
  assert.equal(shown.line, "iOS Simulators: not available");
  assert.match(shown.problem, /Command Line Tools are not enough/);
  assert.equal(shown.create, false);
  assert.equal(iosStatus(bridge()).state, "none");
  assert.equal(iosRowView(bridge()), null);
});

test("a ready Mac names Xcode and iOS, WebDriverAgent's state and its simulator apps", () => {
  const shown = iosRowView(mac());
  assert.equal(shown.line, "iOS Simulators: ready (Xcode 26.6, iOS 26.5)");
  assert.equal(shown.wda.text, "WebDriverAgent 16.15.3 ready");
  // Simulator apps are on: what that means and the command that turns them off.
  assert.equal(shown.apps.allowed, true);
  assert.match(shown.apps.text, /^Simulator apps allowed/);
  assert.match(shown.apps.note, /runs as your user on that Mac/);
  assert.equal(shown.apps.command, SIMULATOR_APPS_OFF_COMMAND);
  assert.equal(SIMULATOR_APPS_OFF_COMMAND, "agentpier-device-bridge ios apps off");
  assert.match(shown.apps.commandLabel, /turns simulator apps off/);
  // Turned off on the Mac: the command that turns them on again, no note.
  const off = iosRowView(mac(ios({ apps: false }))).apps;
  assert.equal(off.allowed, false);
  assert.match(off.text, /^Simulator apps are off/);
  assert.equal(off.note, "");
  assert.equal(off.command, SIMULATOR_APPS_ON_COMMAND);
  assert.equal(SIMULATOR_APPS_ON_COMMAND, "agentpier-device-bridge ios apps on");
  assert.match(off.commandLabel, /turns simulator apps on/);
  // A failed download is offered again, a runner that did not start is not.
  const failed = iosRowView(
    mac(
      ios({
        wda: { version: "16.15.3", state: "failed", problem: "WDA_DOWNLOAD_FAILED" },
      }),
    ),
  );
  assert.equal(failed.wda.alert, true);
  assert.equal(failed.wda.retry, true);
  assert.equal(
    iosRowView(
      mac(ios({ wda: { version: "16.15.3", state: "failed", problem: "WDA_FAILED" } })),
    ).wda.retry,
    false,
  );
  assert.match(
    iosRowView(
      mac(ios({ wda: { version: "16.15.3", state: "downloading", problem: null } })),
    ).wda.text,
    /Downloading/,
  );
});

test("found simulators have Add; New simulator only when ready and below the limit", () => {
  const shown = foundSimulatorView(found());
  assert.equal(shown.addable, true);
  assert.equal(shown.sub, "iPhone 17 · iOS 26.5 · Booted");
  const created = foundSimulatorView(found({ created: true, state: "shutdown" }));
  assert.equal(created.sub, "iPhone 17 · iOS 26.5 · Shut down · Created by AgentPier");
  const added = foundSimulatorView(found({ deviceId: "d-1" }), [simulatorDevice()]);
  assert.equal(added.addable, false);
  assert.equal(added.added, "Added as Test iPhone");
  const gone = foundSimulatorView(found({ available: false }));
  assert.equal(gone.addable, false);
  assert.match(gone.reason, /runtime/);
  const list = [
    mac(ios(), { simulators: [found({ deviceId: "d-1" }), found({ udid: "X" })] }),
  ];
  assert.equal(firstAddableSimulator(list).simulator.udid, "X");
  assert.equal(iosRowView(mac()).create, true);
  assert.equal(iosRowView(mac(ios(), { online: false })).create, false);
  assert.equal(iosRowView(mac(ios({ problem: "NO_RUNTIME" }))).create, false);
  const five = Array.from({ length: 5 }, (_, n) => simulatorDevice({ id: `d-${n}` }));
  const full = iosRowView(mac(), five);
  assert.equal(full.create, false);
  assert.match(full.limits, /^5 of 5 simulators created by AgentPier, 0 of 3 running/);
  assert.deepEqual(creatableMacs([mac(), bridge()]).length, 1);
  // The server's defaults: the first iPhone type, the newest runtime.
  const choices = simulatorChoices(mac());
  assert.equal(choices.deviceType, "com.apple.CoreSimulator.SimDeviceType.iPhone-17");
  assert.equal(choices.runtime, "com.apple.CoreSimulator.SimRuntime.iOS-26-5");
});

test("the unpair confirmation names the created simulators, which stay", () => {
  const target = mac(ios(), {
    simulators: [
      found({ udid: "A", name: "Made earlier", created: true }),
      found({ udid: "B", name: "Owner's iPhone" }),
    ],
  });
  const names = unpairSimulators(target, [
    simulatorDevice({ name: "Test iPhone" }),
    simulatorDevice({ id: "d-2", name: "Found one", owned: false }),
    simulatorDevice({
      id: "d-3",
      name: "Elsewhere",
      place: { kind: "bridge", id: "b-2" },
    }),
  ]);
  assert.deepEqual(names.devices, ["Test iPhone", "Found one"]);
  assert.deepEqual(names.created, ["Test iPhone", "Made earlier"]);
  assert.match(en.devicesCopy.bridges.unpairDialog.created("x"), /stay on it/);
});

test("a Mac's created count is the bridge's: listed created simulators not added count too", () => {
  const listed = [
    found({ udid: "A", created: true, deviceId: "d-1" }),
    found({ udid: "B", created: true }),
    found({ udid: "C", created: true }),
    found({ udid: "D" }),
  ];
  const target = mac(ios(), { simulators: listed });
  const devices = [
    simulatorDevice({ id: "d-1" }),
    // A draft that has no udid yet, and a found one, which does not count.
    simulatorDevice({ id: "d-2", name: "Being made" }),
    simulatorDevice({ id: "d-3", owned: false }),
  ];
  // d-1 (also listed), d-2, B and C.
  assert.match(iosRowView(target, devices).limits, /^4 of 5 simulators created/);
  assert.equal(iosRowView(target, devices).create, true);
  const full = mac(ios(), {
    simulators: [...listed, found({ udid: "E", created: true })],
  });
  assert.match(iosRowView(full, devices).limits, /^5 of 5/);
  assert.equal(iosRowView(full, devices).create, false);
});

test("an offline Mac says so for its simulators instead of its last hello's ready", () => {
  const away = iosRowView(mac(ios(), { online: false }));
  assert.equal(away.line, "iOS Simulators: the Mac is offline");
  assert.equal(away.wda, null);
  assert.equal(away.apps, null);
  assert.equal(away.create, false);
  assert.equal(away.problem, "");
  // A problem of its last hello is not said as current either.
  assert.equal(
    iosRowView(mac(ios({ problem: "NO_RUNTIME" }), { online: false })).problem,
    "",
  );
});

test("the empty list offers New simulator only where the button is", () => {
  assert.match(iosRowView(mac()).empty, /New simulator/);
  const five = Array.from({ length: 5 }, (_, n) => simulatorDevice({ id: `d-${n}` }));
  assert.doesNotMatch(iosRowView(mac(), five).empty, /New simulator/);
  assert.match(iosRowView(mac(), five).empty, /Xcode/);
});

test("New simulator keeps the chosen Mac, and says when it can no longer take one", () => {
  const studio = mac();
  const other = mac(ios(), { id: "b-2", name: "Desk Mac" });
  assert.equal(createTarget([studio, other], "b-2").mac, other);
  assert.equal(createTarget([studio, other], "b-2").reason, "");
  // The chosen Mac left the list: no fallback to another one.
  const gone = createTarget([studio], "b-2", [studio, other]);
  assert.equal(gone.mac, null);
  assert.match(gone.reason, /^Desk Mac can no longer take a new simulator/);
  assert.equal(createTarget([studio], null).mac, studio);
});
