/*
 * The phones a device bridge found (its `{ t: "phones", list }` message,
 * client/adb-tracker.js), as AgentPier keeps them: bounded strings and known shapes
 * only, at most 32 phones of 4 transports each. A phone is
 *
 *   { identity, state, serials: [{ serial, transport, state }], model,
 *     manufacturer, android, sdk }
 *
 * `identity` is what the phone calls itself (`ro.serialno`), or `serial:<adb
 * serial>` for one that cannot be asked yet (unauthorized) or that names no
 * usable serial number (`unidentified`). `ambiguous`: two phones of one transport
 * report the same serial number. A found phone is not a
 * device: the owner adds it (DeviceService#addPhone), and only then is it offered.
 */
const STATES = ["device", "unauthorized", "offline", "unidentified", "ambiguous"];
// What a single transport can be in (adb's own states).
const TRANSPORT_STATES = ["device", "unauthorized", "offline"];
const TRANSPORTS = ["usb", "wifi"];
const SERIAL = /^[\w.:-]{1,100}$/;
const IDENTITY = /^[\w.:-]{1,100}$/;
const MAX_PHONES = 32;
const MAX_SERIALS = 4;

const text = (value, length) => (typeof value === "string" ? value.slice(0, length) : "");

function serialsOf(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry) =>
        entry &&
        SERIAL.test(entry.serial) &&
        TRANSPORTS.includes(entry.transport) &&
        TRANSPORT_STATES.includes(entry.state),
    )
    .slice(0, MAX_SERIALS)
    .map(({ serial, transport, state }) => ({ serial, transport, state }));
}

/** The valid phones of a `phones` message; anything malformed is left out. */
export function phoneList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const phones = [];
  for (const entry of list) {
    if (phones.length >= MAX_PHONES) break;
    if (!entry || typeof entry !== "object") continue;
    const { identity, state } = entry;
    if (typeof identity !== "string" || !IDENTITY.test(identity) || seen.has(identity))
      continue;
    if (!STATES.includes(state)) continue;
    const serials = serialsOf(entry.serials);
    if (!serials.length) continue;
    seen.add(identity);
    phones.push({
      identity,
      state,
      serials,
      model: text(entry.model, 60),
      manufacturer: text(entry.manufacturer, 60),
      android: text(entry.android, 20),
      sdk:
        Number.isInteger(entry.sdk) && entry.sdk > 0 && entry.sdk < 1000
          ? entry.sdk
          : null,
    });
  }
  return phones;
}

/** The serial a phone is reached by: USB first, then Wi-Fi; null when none is ready. */
export function routeOf(phone) {
  // A phone that cannot be told apart from another is reached by neither serial.
  if (phone?.state === "ambiguous") return null;
  const ready = (phone?.serials ?? []).filter((entry) => entry.state === "device");
  return (
    ready.find((entry) => entry.transport === "usb")?.serial ??
    ready.find((entry) => entry.transport === "wifi")?.serial ??
    null
  );
}

/** What the owner sees of a found phone, with the device it was added as. */
export function foundView(phone, deviceId) {
  const route = routeOf(phone);
  return {
    identity: phone.identity,
    state: phone.state,
    model: phone.model,
    manufacturer: phone.manufacturer,
    android: phone.android,
    sdk: phone.sdk,
    transport: route
      ? phone.serials.find((entry) => entry.serial === route).transport
      : (phone.serials[0]?.transport ?? null),
    transports: [...new Set(phone.serials.map((entry) => entry.transport))],
    deviceId: deviceId ?? null,
  };
}
