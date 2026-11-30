import React from "react";
import SettingsShell from "../../components/SettingsShell.jsx";
import useReturnTarget from "../../app/useReturnTarget.js";
import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";

/**
 * The frame of the Browsers area's pages. The list opens the menu, like every area's
 * first page; a browser's live view leads back to that browser. Either leads back to
 * the page a cross-link came from instead (`returnTo` in `frame.route`: a session's
 * chat for a take-over link). `frame` is `{ route, go, openNavigation,
 * navigationOpen }`.
 */
export default function BrowsersFrame({
  frame,
  title,
  subtitle,
  back,
  sessions,
  children,
}) {
  const returned = useReturnTarget(frame.route, frame.go, sessions);
  const leading = returned ?? back;
  return (
    <SettingsShell
      className="browsers-shell"
      title={title ?? copy.area}
      subtitle={subtitle}
      leading={leading ? "back" : "menu"}
      leadingLabel={leading?.label}
      onLeading={leading ? leading.back : frame.openNavigation}
      navigationOpen={frame.navigationOpen}
      actions={frame.actions}
    >
      {children}
    </SettingsShell>
  );
}
