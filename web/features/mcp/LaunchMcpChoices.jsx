import React, { useId } from "react";
import Switch from "../../components/Switch.jsx";
import { mcpCopy as copy } from "../../lib/i18n/messages/mcp.js";
export default function LaunchMcpChoices({
  selection,
  change,
  modsAuthor,
  changeModsAuthor,
}) {
  const hintId = useId();
  return (
    <>
      <label className="agentbus-launch">
        <input
          type="checkbox"
          checked={Boolean(selection)}
          onChange={(event) => change(event.target.checked)}
        />
        <span>
          <strong>{copy.sessionTools}</strong>
          <small>{copy.sessionToolsSummary}</small>
        </span>
      </label>
      {/* Never part of "all": the owner allows writing mods on its own. */}
      <div className="ssh-launch">
        <Switch
          label={copy.scopeLabels["mods:author"]}
          checked={Boolean(selection) && modsAuthor}
          disabled={!selection}
          aria-describedby={hintId}
          onChange={changeModsAuthor}
        />
        <p id={hintId}>{copy.modsAuthorHint}</p>
      </div>
    </>
  );
}
