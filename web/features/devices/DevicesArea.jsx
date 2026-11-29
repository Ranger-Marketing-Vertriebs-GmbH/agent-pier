import React from "react";
import DevicesPage from "./DevicesPage.jsx";
import DeviceViewPage from "./view/DeviceViewPage.jsx";

/**
 * The Devices area (menu › Devices, /devices), owner only: the device list with the
 * installation of the Android components, or one device's live view (/devices/<id>).
 */
export default function DevicesArea({
  route,
  navigate,
  sessions,
  openNavigation,
  navigationOpen,
}) {
  const frame = { route, go: navigate, openNavigation, navigationOpen };
  return route.deviceId ? (
    // Another device starts anew.
    <DeviceViewPage
      key={route.deviceId}
      frame={frame}
      deviceId={route.deviceId}
      takeover={route.takeover === true}
      sessions={sessions}
    />
  ) : (
    <DevicesPage frame={frame} />
  );
}
