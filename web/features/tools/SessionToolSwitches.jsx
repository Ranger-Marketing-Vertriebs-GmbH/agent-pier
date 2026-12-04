import React, { useId } from "react";
import Switch from "../../components/Switch.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import { sessionToolsCopy as copy } from "../../lib/i18n/messages/tools.js";
import { SESSION_TOOLS } from "../../../server/features/tools/session-tools.js";
// The launch dialog's extension blocks share the SSH block's layout (`ssh-launch`).
import "../ssh/ssh.css";

/** The tools of `utilities` (workspace state) a session can be granted: installed. */
export const installedSessionTools = (utilities) =>
  SESSION_TOOLS.filter((id) =>
    (utilities || []).some((item) => item.id === id && item.installed === true),
  );

/** `list` with tool `id` switched `on`, in canonical order. */
export const switchTool = (list, id, on) =>
  SESSION_TOOLS.filter((tool) => (tool === id ? on : list.includes(tool)));

/**
 * One switch per managed tool of `tools` (REA, Craft Anything) a session may be
 * granted (server/features/tools/session-tools.js). `onChange(next)` receives the
 * whole grant; `notes` maps a tool to a status line below its switch.
 */
export default function SessionToolSwitches({
  tools,
  selected,
  onChange,
  hint,
  disabled = false,
  notes = {},
}) {
  const hintId = useId();
  if (!tools.length) return null;
  return (
    <div className="ssh-launch" data-session-tools>
      <GroupLabel as="h3">{copy.title}</GroupLabel>
      {tools.map((id) => (
        <React.Fragment key={id}>
          <Switch
            label={copy.names[id]}
            checked={selected.includes(id)}
            disabled={disabled}
            aria-describedby={hintId}
            onChange={(on) => onChange(switchTool(selected, id, on))}
          />
          {notes[id] && <p role="status">{notes[id]}</p>}
        </React.Fragment>
      ))}
      <p id={hintId}>{hint}</p>
    </div>
  );
}
