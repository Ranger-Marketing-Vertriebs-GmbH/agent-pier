import { devicesCopy } from "../../lib/i18n/messages/devices.js";
import { deviceCreateAction } from "./device-actions.js";
import { deviceViewRoute } from "./view/device-view-route.js";

// The ⌘K entries of Settings › General › Android devices (web/app/search-entries.js
// builds them into the index): the page, its groups, "New device" and each device's
// live view.

// Words people type for it, in both languages; not labels, so not in the catalogs.
// Every word of a query must be in one of them, so the usual pairs are listed too.
const words = [
  "Android Emulator",
  "Android phone",
  "Android Handy",
  "Android Telefon",
  "Android Smartphone",
  "adb",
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

/** `general` is the label path "Settings › General"; `route` the page's route. */
export function devicePageEntries(pageEntry, bilingual, general, route) {
  const page = [...general, bilingual(() => devicesCopy.title)];
  return [
    pageEntry(
      "settings-devices",
      () => devicesCopy.title,
      general,
      { route },
      {
        extra: words,
      },
    ),
    ...[
      ["installation", () => devicesCopy.installation.group],
      ["list", () => devicesCopy.list.group],
      ["limits", () => devicesCopy.limits.group],
    ].map(([id, label]) => pageEntry(`settings-devices-${id}`, label, page, { route })),
  ];
}

/** "New device": opens the page and its dialog (usePageAction in DevicesPage.jsx). */
export const deviceActionEntries = (action, path, route) => [
  action(
    "new-device",
    () => devicesCopy.search.newDevice,
    path,
    { route, pending: deviceCreateAction },
    { extra: createWords },
  ),
];

/**
 * "Live view of <device>" ("Live-Ansicht von <device>") for each device, which opens
 * its view (/settings/devices/<id>), as an agent's browser has its entry. `devices`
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
