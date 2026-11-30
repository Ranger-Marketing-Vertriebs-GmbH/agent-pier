/*
 * The iPhones a device bridge on a Mac found (its `{ t: "iphones", list }` message,
 * client/ios/iphone-tracker.js), as AgentPier keeps them: bounded strings and known
 * shapes only, at most 16. An iPhone is
 *
 *   { udid, name, model, os, transport: "usb" | "network" | null,
 *     state: "ready" | "unpaired" | "developer-mode-off" | "preparing" |
 *            "os-too-old" | "disconnected" }
 *
 * `udid` is its hardware UDID (`00008150-001A2B3C4D5E6F70`, or 40 hex digits on an
 * older model), which never looks like a simulator's UUID: an entry with any other
 * udid is dropped, and so is one in a state AgentPier does not know. Only `ready`
 * may be added (Mac, phone and team are set up); every other state names the
 * step the owner takes. A found iPhone is not a device: the owner adds it
 * (DeviceService#addFound "iphone"), and only then is it offered.
 */
export const IPHONE_UDID = /^(?:[0-9A-F]{8}-[0-9A-F]{16}|[0-9a-fA-F]{40})$/;
export const IPHONE_STATES = Object.freeze([
  "ready",
  "unpaired",
  "developer-mode-off",
  "preparing",
  "os-too-old",
  "disconnected",
]);
const TRANSPORTS = ["usb", "network"];
const MAX_IPHONES = 16;

const text = (value, length) => (typeof value === "string" ? value.slice(0, length) : "");
const osVersion = (value) =>
  typeof value === "string" && /^\d{1,3}(?:\.\d{1,3}){0,3}$/.test(value) ? value : "";

/** The valid iPhones of an `iphones` message; anything malformed is left out. */
export function iphoneList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const iphones = [];
  for (const entry of list) {
    if (iphones.length >= MAX_IPHONES) break;
    if (!entry || typeof entry !== "object") continue;
    const { udid, state } = entry;
    if (typeof udid !== "string" || !IPHONE_UDID.test(udid) || seen.has(udid)) continue;
    if (!IPHONE_STATES.includes(state)) continue;
    seen.add(udid);
    iphones.push({
      udid,
      name: text(entry.name, 100),
      model: text(entry.model, 60),
      os: osVersion(entry.os),
      transport: TRANSPORTS.includes(entry.transport) ? entry.transport : null,
      state,
    });
  }
  return iphones;
}

/** What the owner sees of a found iPhone, with the device it was added as. */
export function iphoneView(entry, deviceId) {
  return { ...entry, deviceId: deviceId ?? null };
}
