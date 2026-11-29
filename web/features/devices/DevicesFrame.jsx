import React from "react";
import SettingsShell from "../../components/SettingsShell.jsx";
import useReturnTarget from "../../app/useReturnTarget.js";
import { devicesCopy as copy } from "../../lib/i18n/messages/devices.js";
import { settingsHubCopy } from "../../lib/i18n/messages/settings.js";
import { devicesRoute } from "./routes.js";

/**
 * The frame of the Devices area's pages. The list (no `view`) opens the menu, like
 * every area's first page; a device's live view (`view`) leads back to the list.
 * Either leads back to the page a cross-link came from instead (`returnTo` in
 * `frame.route`: an agent's Access tab for the list, a session, an agent chat or a
 * split view for a live view); `sessions` names a session origin. `frame` is
 * `{ route, go, openNavigation, navigationOpen }`.
 */
export default function DevicesFrame({
  frame,
  title,
  view = false,
  bar,
  sessions,
  children,
}) {
  const returned = useReturnTarget(frame.route, frame.go, sessions);
  const back = returned ?? {
    label: settingsHubCopy.backTo(copy.area),
    back: () => frame.go(devicesRoute()),
  };
  const leading = view || returned ? "back" : "menu";
  return (
    <SettingsShell
      className="devices-shell"
      title={title ?? copy.area}
      subtitle={view ? copy.viewer.subtitle : undefined}
      leading={leading}
      leadingLabel={leading === "back" ? back.label : undefined}
      onLeading={leading === "back" ? back.back : frame.openNavigation}
      navigationOpen={frame.navigationOpen}
      bar={bar}
    >
      {children}
    </SettingsShell>
  );
}
