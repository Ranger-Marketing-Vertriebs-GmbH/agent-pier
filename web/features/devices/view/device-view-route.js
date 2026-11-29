import { subpage } from "../../settings/settings-navigation.js";

// Where a device's live view is opened from (docs/devices.md "Watch a device and take
// it over"): the device list, ⌘K, the strip of an agent chat or a session, and the
// take-over link an agent or a session writes into its chat. The strip and the link
// wrap the route with `useCrossLink()`, so the view's back arrow returns to that chat
// (`returnTo`, web/app/routes.js); from the list, ⌘K or its bare address it leads to
// the device list.

/** The device list (/settings/devices). */
export const devicesRoute = () => subpage("devices");

/**
 * The route of device `id`'s live view (/settings/devices/<id>); `takeover`
 * (?takeover=1) opens it with **Take over** in focus. It never takes a device over
 * or starts one: that is the owner's click in the view (DeviceViewPage.jsx).
 */
export const deviceViewRoute = (id, { takeover = false } = {}) => ({
  ...subpage("devices"),
  deviceId: id,
  ...(takeover ? { takeover: true } : {}),
});
