// The Devices area (/devices): the device list with the installation of the Android
// components, and each device's live view (/devices/<device id>), docs/devices.md.

// A device's id (server/features/devices/avd-files.js).
const deviceIdentity = /^d-[a-f0-9]{12}$/;

/** The device list (/devices). */
export const devicesRoute = () => ({ view: "devices" });

/**
 * The route of device `id`'s live view (/devices/<id>); `takeover` (?takeover=1)
 * opens it with **Take over** in focus. It never takes a device over or starts one:
 * that is the owner's click in the view (DeviceViewPage.jsx).
 *
 * The view is opened from the device list, ⌘K, the strip of an agent chat or a
 * session, and the take-over link an agent or a session writes into its chat. The
 * strip and the link wrap the route with `useCrossLink()`, so the view's back arrow
 * returns to that chat (`returnTo`, web/app/routes.js); from the list, ⌘K or its bare
 * address it leads to the device list.
 */
export const deviceViewRoute = (id, { takeover = false } = {}) => ({
  view: "devices",
  deviceId: id,
  ...(takeover ? { takeover: true } : {}),
});

/** The route of a /devices address, `{ view: "missing" }` for a bad id, else null. */
export function readDevicesRoute(pathname, search) {
  const match = /^\/devices(?:\/([^/]+))?$/.exec(pathname);
  if (!match) return null;
  if (!match[1]) return devicesRoute();
  if (!deviceIdentity.test(match[1])) return { view: "missing" };
  return deviceViewRoute(match[1], {
    takeover: new URLSearchParams(search).get("takeover") === "1",
  });
}

export const devicesRoutePath = (route) =>
  route.deviceId
    ? `/devices/${encodeURIComponent(route.deviceId)}${route.takeover ? "?takeover=1" : ""}`
    : "/devices";
