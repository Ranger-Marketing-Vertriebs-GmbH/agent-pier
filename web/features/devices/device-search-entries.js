import { devicesCopy } from "../../lib/i18n/messages/devices.js";
import {
  appleTeamAction,
  bridgePairAction,
  foundIphonesAction,
  iphoneAddAction,
  deviceCreateAction,
  phoneAddAction,
  simulatorAddAction,
  simulatorAppsAction,
  simulatorCreateAction,
} from "./device-actions.js";
import { deviceViewRoute, devicesRoute } from "./routes.js";

// The ⌘K entries of the Devices area (menu › Devices; web/app/search-entries.js builds
// them into the index): the page, its groups, "New device" and each device's live
// view, the Computers group with "Pair a computer", "Add phone", the simulator
// actions, "Add iPhone" and "Apple team". The page was
// Settings › General › Android devices: that name stays an alias.
// Its agent groups (each device's Access, "Agents may create devices") are found by
// the words people use for an agent's device access too.

// Words people type for it, in both languages; not labels, so not in the catalogs.
// Every word of a query must be in one of them, so the usual pairs are listed too.
const words = [
  "Android Emulator",
  "Android phone",
  "Android Handy",
  "Android Telefon",
  "Android Smartphone",
  "adb",
  // Where the page was until it got its own menu entry.
  "Settings General Android devices",
  "Einstellungen Allgemein Android-Geräte",
];
const createWords = [
  "New Android device",
  "New Android phone",
  "New phone",
  "Neues Android-Gerät",
  "Neues Android Handy",
  "Neues Handy",
  "Neues Telefon",
];

// Words for the Computers group (paired computers, device bridges), both languages.
const bridgeWords = [
  "Bridges",
  "Device bridge",
  "Device bridges",
  // Not "Phone on …": "phone" alone stays the page's own word.
  "Another computer phone",
  "Real phone",
  "USB phone",
  "Brücke",
  "Gerätebrücke",
  "Anderer Computer Handy",
  "Anderer Computer Telefon",
  "Echtes Telefon",
  // A Mac's iOS Simulators.
  "iOS Simulator",
  "iOS-Simulator",
  "iPhone Simulator",
  "Xcode",
  "WebDriverAgent",
  "Mac Simulator",
  // A Mac's real iPhones.
  "iPhone",
  "Real iPhone",
  "iPhone USB",
  "Echtes iPhone",
  "devicectl",
];
const pairWords = [
  "Pair computer",
  "Pair bridge",
  "Pair device bridge",
  "Connect phone computer",
  "Brücke koppeln",
  "Gerätebrücke koppeln",
  "Computer verbinden",
];
const addPhoneWords = [
  "Add phone",
  "Add Android phone",
  "Add real phone",
  "Offer phone to agents",
  "Handy hinzufügen",
  "Telefon hinzufügen",
  "Echtes Telefon hinzufügen",
  "Android-Telefon hinzufügen",
];

const addSimulatorWords = [
  "Add iOS Simulator",
  "Add iPhone simulator",
  "Offer simulator to agents",
  "iOS-Simulator hinzufügen",
  "iPhone-Simulator hinzufügen",
];
const newSimulatorWords = [
  "New iOS Simulator",
  "New iPhone simulator",
  "Create simulator",
  "Neuer iOS-Simulator",
  "Neuer iPhone-Simulator",
  "Simulator anlegen",
];
const simulatorAppsWords = [
  "Allow simulator apps",
  "Block simulator apps",
  "Turn off simulator apps",
  "Install apps on simulator",
  "ios apps on",
  "ios apps off",
  "Simulator-Apps erlauben",
  "Simulator-Apps sperren",
  "Simulator-Apps ausschalten",
  "Apps auf Simulator installieren",
];

const addIphoneWords = [
  "Add iPhone",
  "Add real iPhone",
  "Connect iPhone",
  "Offer iPhone to agents",
  "iPhone hinzufügen",
  "Echtes iPhone hinzufügen",
  "iPhone verbinden",
];
const appleTeamWords = [
  "Apple team",
  "Apple-Team",
  "Apple developer team",
  "Apple-Entwicklerteam",
  "Team ID",
  "Team-ID",
  "Signing team",
  "Signierteam",
  "ios team",
  "Code signing iPhone",
  "iPhone signieren",
];
const foundIphoneWords = [
  "Found iPhones",
  "Gefundene iPhones",
  "Developer Mode",
  "Entwicklermodus",
  "Trust iPhone",
  "Trust this computer",
  "iPhone vertrauen",
  "Diesem Computer vertrauen",
  "iPhone not connected",
  "iPhone nicht verbunden",
];

// Words for the agents' access on the page, in both languages.
const accessWords = [
  "Agent device access",
  "Assign device to agent",
  "Agents Android devices",
  "Agent Gerätezugriff",
  "Gerät Agent zuweisen",
  "Agenten Android-Geräte",
];

/** The label path of the Devices page: "Devices". */
export const devicesPath = (bilingual) => [bilingual(() => devicesCopy.area)];

/** `menu` is the label path "Menu › Work" of the page's menu entry. */
export function devicePageEntries(pageEntry, bilingual, menu) {
  const route = devicesRoute();
  return [
    pageEntry(
      "devices",
      () => devicesCopy.area,
      menu,
      { route },
      {
        suggested: true,
        // Its former name, "Android devices".
        aliases: [() => devicesCopy.title],
        extra: words,
      },
    ),
    ...[
      ["installation", () => devicesCopy.installation.group],
      ["list", () => devicesCopy.list.group],
      ["agents", () => devicesCopy.grants.createGroup, accessWords],
      ["access", () => devicesCopy.grants.access, accessWords],
      ["limits", () => devicesCopy.limits.group],
      ["bridges", () => devicesCopy.bridges.group, bridgeWords],
    ].map(([id, label, extra]) =>
      pageEntry(
        `devices-${id}`,
        label,
        devicesPath(bilingual),
        { route },
        extra ? { extra } : undefined,
      ),
    ),
  ];
}

/**
 * "New device", "Pair a computer", "Add phone", "Add simulator", "New simulator"
 * and "Add iPhone": each opens the page and its dialog (usePageAction in
 * DevicesPage.jsx and bridges/BridgesSection.jsx; "Add phone", "Add simulator" and
 * "Add iPhone" open the first one a computer found that can be added). "Simulator
 * apps", "Apple team" and "Found iPhones" bring the first Mac's switch, team
 * select or found iPhones into view.
 */
export const deviceActionEntries = (action, path) => [
  action(
    "pair-computer",
    () => devicesCopy.search.pairComputer,
    path,
    { route: devicesRoute(), pending: bridgePairAction },
    { extra: pairWords },
  ),
  action(
    "add-phone",
    () => devicesCopy.search.addPhone,
    path,
    { route: devicesRoute(), pending: phoneAddAction },
    { extra: addPhoneWords },
  ),
  action(
    "add-simulator",
    () => devicesCopy.search.addSimulator,
    path,
    { route: devicesRoute(), pending: simulatorAddAction },
    { extra: addSimulatorWords },
  ),
  action(
    "new-simulator",
    () => devicesCopy.search.newSimulator,
    path,
    { route: devicesRoute(), pending: simulatorCreateAction },
    { extra: newSimulatorWords },
  ),
  action(
    "simulator-apps",
    () => devicesCopy.search.simulatorApps,
    path,
    { route: devicesRoute(), pending: simulatorAppsAction },
    { extra: simulatorAppsWords },
  ),
  action(
    "add-iphone",
    () => devicesCopy.search.addIphone,
    path,
    { route: devicesRoute(), pending: iphoneAddAction },
    { extra: addIphoneWords },
  ),
  action(
    "apple-team",
    () => devicesCopy.search.appleTeam,
    path,
    { route: devicesRoute(), pending: appleTeamAction },
    { extra: appleTeamWords },
  ),
  action(
    "found-iphones",
    () => devicesCopy.search.foundIphones,
    path,
    { route: devicesRoute(), pending: foundIphonesAction },
    { extra: foundIphoneWords },
  ),
  action(
    "new-device",
    () => devicesCopy.search.newDevice,
    path,
    { route: devicesRoute(), pending: deviceCreateAction },
    { extra: createWords },
  ),
];

/**
 * "Live view of <device>" ("Live-Ansicht von <device>") for each device, which opens
 * its view (/devices/<id>), as an agent's browser has its entry. `devices`
 * is the device list (empty on a host without devices), `path` the label path of the
 * devices page, `helpers` search-labels.js' `bilingual`, `join` and `same`.
 */
export const deviceViewEntries = (devices, path, { bilingual, join, same }) =>
  (Array.isArray(devices) ? devices : [])
    .filter((device) => typeof device?.id === "string" && device.name)
    .map((device) => ({
      id: `device:${device.id}:view`,
      group: "pages",
      label: bilingual(() => devicesCopy.viewer.searchEntry(String(device.name))),
      path: join(
        path,
        same(device.name),
        bilingual(() => devicesCopy.viewer.subtitle),
      ),
      target: { route: deviceViewRoute(device.id) },
      aliases: [],
    }));
