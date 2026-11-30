import React, { useEffect } from "react";
import GroupLabel from "../../components/GroupLabel.jsx";
import GrantPicker from "../../components/GrantPicker.jsx";
import { browsersCopy } from "../../lib/i18n/messages/browsers.js";
import { browserGrantEntries, keptIds } from "./browser-view.js";
// The launch dialog's extension blocks share the SSH block's layout (`ssh-launch`).
import "../ssh/ssh.css";

/**
 * The new-session dialog's Browsers (coding CLIs only), sent as `browserAccess:
 * { browserIds }`: the browsers the session may use besides its project's. `browsers`
 * is the owner's list (useBrowsers); a browser deleted meanwhile drops from the
 * choice. `tools` says whether the session starts with AgentPier tools, which carry
 * the browser tools.
 */
export default function LaunchBrowserChoices({ browsers, selected, change, tools }) {
  const copy = browsersCopy.session;
  useEffect(() => {
    const kept = keptIds(selected, browsers);
    if (kept !== selected) change(kept);
  }, [browsers, selected, change]);
  return (
    <div className="ssh-launch" data-launch-browsers>
      {/* Without a browser the picker shows its empty text only: the heading is ours. */}
      {!browsers.length && <GroupLabel as="h3">{copy.title}</GroupLabel>}
      <GrantPicker
        stacked
        entries={browserGrantEntries(browsers)}
        selected={selected}
        onChange={change}
        typeLabel={copy.typeLabel}
        listLabel={copy.title}
        heading={copy.title}
        emptyText={copy.empty}
      />
      <p>{copy.launchHint}</p>
      {!tools && selected.length > 0 && <p role="status">{copy.toolsOff}</p>}
    </div>
  );
}
