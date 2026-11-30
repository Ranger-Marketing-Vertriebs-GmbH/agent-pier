import test from "node:test";
import assert from "node:assert/strict";
import { setLanguage, withLanguage } from "../../web/lib/i18n/index.js";
import {
  IOS_DEVICE_PROBLEMS,
  WDA_DEVICE_PROBLEMS,
} from "../../server/features/device-bridges/bridge-hello.js";
import { IPHONE_STATES } from "../../server/features/device-bridges/bridge-iphones.js";
import {
  KEYCHAIN_COMMAND,
  canSign,
  defaultIphoneName,
  firstAddableIphone,
  foundIphoneView,
  iphoneProblemText,
  iphoneRowView,
  iphoneStatus,
  isIphone,
} from "../../web/features/devices/bridges/iphone-view.js";
import { deviceRowView } from "../../web/features/devices/device-view.js";
import * as de from "../../web/lib/i18n/de/devices.js";
import * as en from "../../web/lib/i18n/en/devices.js";

setLanguage("en");

const TEAM = { id: "ABCDE12345", name: "Test Person" };
const OTHER = { id: "ZYXWV98765", name: "Other Ltd" };
// A Mac's `ios-device` capability as bridge-hello.js keeps it.
const capability = (patch = {}) => ({
  xcode: { version: "26.6", build: "17F113" },
  devicectl: "518.33",
  teams: [TEAM],
  team: TEAM,
  wda: { version: "16.15.3", state: "absent", problem: null },
  problem: null,
  ...patch,
});
const mac = (ios = capability(), patch = {}) => ({
  id: "b-000000000001",
  name: "Studio Mac",
  online: true,
  os: "darwin",
  capabilities: { android: null, "ios-simulator": null, "ios-device": ios },
  found: [],
  simulators: [],
  iphones: [],
  ...patch,
});
const iphone = (patch = {}) => ({
  udid: "00008150-001A2B3C4D5E6F70",
  name: "David's iPhone",
  model: "iPhone 17 Pro Max",
  os: "27.2.1",
  transport: "usb",
  state: "ready",
  deviceId: null,
  ...patch,
});

test("each iPhone problem code and found state has a DE and EN line", () => {
  for (const code of [...IOS_DEVICE_PROBLEMS, ...WDA_DEVICE_PROBLEMS])
    for (const language of ["de", "en"])
      withLanguage(language, () => {
        const text = iphoneProblemText(code, { team: TEAM });
        assert.ok(text.length > 10, `${language} ${code}`);
        assert.doesNotMatch(text, /undefined/, `${language} ${code}`);
      });
  for (const state of IPHONE_STATES)
    for (const catalog of [de, en]) {
      const { iphones } = catalog.devicesCopy.bridges;
      assert.equal(typeof iphones.states[state], "string", state);
      if (state !== "ready") assert.ok(iphones.steps[state].length > 10, state);
    }
  // Keys and arguments match in both languages.
  assert.deepEqual(
    Object.keys(de.devicesCopy.bridges.iphones).sort(),
    Object.keys(en.devicesCopy.bridges.iphones).sort(),
  );
  assert.equal(
    iphoneProblemText("SOMETHING_NEW"),
    en.devicesCopy.unknownCode("SOMETHING_NEW"),
  );
});

test("a Mac without the capability shows no iPhone part", () => {
  assert.equal(iphoneStatus(mac(null)).state, "none");
  assert.equal(iphoneRowView(mac(null)), null);
  assert.equal(canSign(mac(null)), false);
});

test("a ready Mac names its team, the UI driver's state and lists its iPhones", () => {
  const shown = iphoneRowView(mac());
  assert.equal(shown.line, "iPhones: ready (team Test Person)");
  assert.equal(shown.problem, "");
  assert.equal(shown.found, true);
  assert.match(shown.wda.text, /built on this Mac with your Apple team/);
  assert.equal(shown.wda.retry, false);
  assert.equal(shown.team.value, TEAM.id);
  assert.deepEqual(
    shown.team.options.map((option) => option.label),
    ["None", "Test Person (ABCDE12345)"],
  );
  assert.equal(canSign(mac()), true);
  const built = iphoneRowView(
    mac(capability({ wda: { version: "16.15.3", state: "ready", problem: null } })),
  );
  assert.equal(built.wda.text, "WebDriverAgent 16.15.3 built for the iPhones");
  const building = mac(
    capability({ wda: { version: "16.15.3", state: "building", problem: null } }),
  );
  assert.equal(iphoneStatus(building).state, "building");
  assert.equal(iphoneRowView(building).line, "iPhones: building the UI driver …");
});

test("the team select offers only the paid teams Xcode lists, and shows an unlisted one as a problem", () => {
  const unset = iphoneRowView(mac(capability({ team: null, problem: "TEAM_NOT_SET" })));
  assert.equal(unset.line, "iPhones: not ready");
  assert.equal(unset.problem, "Choose your Apple developer team.");
  assert.equal(unset.team.value, "");
  assert.equal(unset.found, true);
  const unknown = iphoneRowView(
    mac(
      capability({
        teams: [OTHER],
        team: { id: TEAM.id, name: null },
        problem: "TEAM_UNKNOWN",
      }),
    ),
  );
  assert.match(unknown.problem, /no longer lists team ABCDE12345/);
  assert.equal(unknown.team.value, TEAM.id);
  const options = unknown.team.options;
  assert.deepEqual(
    options.map((option) => [option.value, !!option.disabled]),
    [
      ["", false],
      [OTHER.id, false],
      [TEAM.id, true],
    ],
  );
  assert.match(options[2].label, /not listed by Xcode/);
  assert.equal(
    canSign(
      mac(capability({ team: { id: TEAM.id, name: null }, problem: "TEAM_UNKNOWN" })),
    ),
    false,
  );
});

test("a free-only or missing account shows its problem and no select", () => {
  for (const [problem, words] of [
    ["TEAM_FREE", /Free Apple IDs cannot sign/],
    ["XCODE_NO_ACCOUNT", /Xcode › Settings › Accounts/],
  ]) {
    const shown = iphoneRowView(mac(capability({ teams: [], team: null, problem })));
    assert.match(shown.problem, words, problem);
    assert.equal(shown.team, null, problem);
    assert.equal(shown.found, true, problem);
    assert.equal(shown.wda, null, problem);
  }
  // Xcode itself: no found list either.
  const missing = iphoneRowView(
    mac(capability({ xcode: null, teams: [], team: null, problem: "XCODE_MISSING" })),
  );
  assert.equal(missing.found, false);
  assert.match(missing.problem, /Command Line Tools are not enough/);
});

test("a failed UI driver build says why, with Try again; a locked keychain shows the command", () => {
  for (const problem of [
    "WDA_DOWNLOAD_FAILED",
    "WDA_BUILD_FAILED",
    "WDA_SIGNING_FAILED",
    "WDA_KEYCHAIN_LOCKED",
  ]) {
    const shown = iphoneRowView(
      mac(capability({ wda: { version: "16.15.3", state: "failed", problem } })),
    );
    assert.equal(shown.line, "iPhones: the UI driver could not be built", problem);
    assert.equal(shown.wda.alert, true, problem);
    assert.equal(shown.wda.retry, true, problem);
    assert.equal(shown.keychain, problem === "WDA_KEYCHAIN_LOCKED", problem);
    assert.equal(
      iphoneStatus(mac(capability({ wda: { state: "failed", problem } }))).code,
      problem,
    );
  }
  assert.match(iphoneProblemText("WDA_KEYCHAIN_LOCKED"), /not over SSH/);
  assert.equal(
    KEYCHAIN_COMMAND,
    "security set-key-partition-list -S apple-tool:,apple:,codesign: -s ~/Library/Keychains/login.keychain-db",
  );
  // A UI driver failure never blocks adding: it is built at the first use.
  assert.equal(
    canSign(mac(capability({ wda: { state: "failed", problem: "WDA_BUILD_FAILED" } }))),
    true,
  );
});

test("a UI driver problem is said in the UI driver's words, also XCODE_NO_ACCOUNT", () => {
  const shown = iphoneRowView(
    mac(
      capability({
        wda: { version: "16.15.3", state: "failed", problem: "XCODE_NO_ACCOUNT" },
      }),
    ),
  );
  assert.equal(shown.wda.text, en.devicesCopy.bridges.iphoneWda.XCODE_NO_ACCOUNT);
  assert.equal(shown.wda.retry, true);
  const signing = iphoneRowView(
    mac(
      capability({
        wda: { version: "16.15.3", state: "failed", problem: "WDA_SIGNING_FAILED" },
      }),
    ),
  );
  assert.match(signing.wda.text, /Apple Development certificate/);
  // The Mac's own problem keeps the account wording.
  assert.equal(
    iphoneProblemText("XCODE_NO_ACCOUNT"),
    en.devicesCopy.bridges.iphones.problems.XCODE_NO_ACCOUNT,
  );
});

test("an offline Mac says so, with no select or found list", () => {
  const shown = iphoneRowView(mac(capability(), { online: false }));
  assert.equal(shown.line, "iPhones: the Mac is offline");
  assert.equal(shown.team, null);
  assert.equal(shown.found, false);
  assert.equal(canSign(mac(capability(), { online: false })), false);
});

test("Add appears only for ready iPhones on a Mac that can sign", () => {
  const ready = foundIphoneView(iphone());
  assert.equal(ready.addable, true);
  assert.equal(ready.label, "David's iPhone");
  assert.equal(ready.sub, "iPhone 17 Pro Max · iOS 27.2.1 · USB · Ready");
  assert.equal(ready.reason, "");
  for (const [state, words] of [
    ["unpaired", /tap Trust/],
    ["developer-mode-off", /Privacy & Security › Developer Mode/],
    ["preparing", /Preparing the iPhone/],
    ["os-too-old", /iOS 17 or later/],
    ["disconnected", /Not connected/],
  ]) {
    const shown = foundIphoneView(iphone({ state }));
    assert.equal(shown.addable, false, state);
    assert.match(shown.reason, words, state);
  }
  const unsigned = foundIphoneView(iphone(), [], { signing: false });
  assert.equal(unsigned.addable, false);
  assert.match(unsigned.reason, /cannot sign for iPhones yet/);
  const added = foundIphoneView(iphone({ deviceId: "d1" }), [{ id: "d1", name: "Work" }]);
  assert.equal(added.addable, false);
  assert.equal(added.added, "Added as Work");
  assert.equal(added.reason, "");
  assert.equal(defaultIphoneName(iphone({ name: "x".repeat(60) })).length, 40);

  // ⌘K Add iPhone: the first ready one on a Mac that can sign.
  const unsignedMac = mac(capability({ team: null, problem: "TEAM_NOT_SET" }), {
    iphones: [iphone()],
  });
  assert.equal(firstAddableIphone([unsignedMac]), null);
  const signed = mac(capability(), {
    id: "b-2",
    iphones: [iphone({ state: "unpaired", udid: "00008150-0000000000000002" }), iphone()],
  });
  const first = firstAddableIphone([unsignedMac, signed]);
  assert.equal(first.bridge.id, "b-2");
  assert.equal(first.iphone.udid, iphone().udid);
});

test("an iPhone's device row names its Mac and why it is away, and offers only Remove", () => {
  const device = {
    id: "d1",
    name: "Work iPhone",
    source: "iphone",
    kind: "phone",
    platform: "ios",
    place: { kind: "bridge", id: "b-000000000001", name: "Studio Mac" },
    presence: { online: false, reason: "DEVICE_IPHONE_DEVELOPER_MODE_OFF" },
    assignments: [],
    recentUsers: [],
  };
  assert.equal(isIphone(device), true);
  assert.equal(isIphone({ ...device, platform: "android" }), false);
  const away = deviceRowView(device, { availability: { available: true }, bridges: [] });
  assert.equal(away.sub, "iPhone on Studio Mac");
  assert.equal(away.stateText, "Not connected");
  assert.match(away.note, /Developer Mode is off on this iPhone/);
  assert.deepEqual(
    away.actions.map((action) => action.kind),
    ["remove"],
  );
  const here = deviceRowView(
    { ...device, presence: { online: true, reason: null } },
    {
      availability: { available: true },
      bridges: [{ id: "b-000000000001", name: "Mini" }],
    },
  );
  assert.equal(here.sub, "iPhone on Mini");
  assert.equal(here.stateText, "Connected");
  assert.equal(here.note, "");
  // The removal says that only AgentPier's own UI driver leaves the phone.
  for (const catalog of [de, en]) {
    const dialog = catalog.devicesCopy.removeIphoneDialog;
    assert.match(dialog.body, /WebDriverAgent/);
  }
  assert.match(
    en.devicesCopy.removeIphoneDialog.body,
    /Nothing else on the iPhone changes/,
  );
  // Only a connected iPhone loses the driver; an offline Mac removes nothing.
  assert.match(en.devicesCopy.removeIphoneDialog.body, /otherwise that app stays/);
  const { unpairDialog } = en.devicesCopy.bridges;
  assert.match(unpairDialog.iphones("A"), /on the others it stays/);
  assert.match(unpairDialog.iphonesOffline("A"), /The Mac is offline/);
  assert.doesNotMatch(unpairDialog.iphonesOffline("A"), /removes/);
});
