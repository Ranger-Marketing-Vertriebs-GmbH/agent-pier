import React from "react";
import Icon from "../../components/Icon.jsx";
import LaunchMcpChoices from "../mcp/LaunchMcpChoices.jsx";
import LaunchSshChoices from "../ssh/LaunchSshChoices.jsx";
import LaunchSecretChoices from "../secrets/LaunchSecretChoices.jsx";
import LaunchAgentChoices from "../session-talk/LaunchAgentChoices.jsx";
import LaunchDeviceChoices from "../devices/LaunchDeviceChoices.jsx";
import LaunchBrowserChoices from "../browsers/LaunchBrowserChoices.jsx";
import SessionToolSwitches from "../tools/SessionToolSwitches.jsx";
import { launchSummary } from "../devices/session-device-access.js";
import { sessionTalkCopy } from "../../lib/i18n/messages/session-talk.js";
import { browsersCopy } from "../../lib/i18n/messages/browsers.js";
import { secretsCopy } from "../../lib/i18n/messages/secrets.js";
import { sessionToolsCopy } from "../../lib/i18n/messages/tools.js";
import { launchDialogCopy as copy } from "../../lib/i18n/messages/sessions.js";

/**
 * New session › Extensions: what the session gets besides its CLI (AgentBus,
 * AgentPier tools, SSH, secrets, agents, devices, browsers, REA and Craft Anything),
 * with a one-line summary while collapsed. The launch dialog keeps every choice;
 * `choices` holds each value and its setter, the flags say which blocks apply.
 */
export default function LaunchExtensions({
  coding,
  profileId,
  agentChoice,
  agentIds,
  deviceChoice,
  assignable,
  deviceAccess,
  browserChoice,
  ownBrowsers,
  chosenBrowsers,
  grantable,
  tools,
  choices,
}) {
  const {
    busEnabled,
    setBusEnabled,
    agentpierTools,
    setAgentpierTools,
    modsAuthor,
    setModsAuthor,
    sshAccessIds,
    setSshAccessIds,
    secretIds,
    setSecretIds,
    agentAccessIds,
    setAgentAccessIds,
    deviceDraft,
    setDeviceDraft,
    browserIds,
    setBrowserIds,
    setToolAccess,
  } = choices;
  return (
    <details className="launch-extensions">
      <summary>
        <Icon name="chevron" />
        <span>
          <strong>{copy.extensions}</strong>
          <small>
            {[
              ...(coding
                ? [
                    busEnabled ? copy.busEnabled : copy.busDisabled,
                    agentpierTools ? copy.toolsEnabled : copy.toolsDisabled,
                  ]
                : []),
              copy.sshSummary(sshAccessIds.length),
              ...(!profileId && secretIds.length
                ? [secretsCopy.launchSummary(secretIds.length)]
                : []),
              ...(agentIds.length
                ? [sessionTalkCopy.launch.summary(agentIds.length)]
                : []),
              ...(deviceAccess ? [launchSummary(deviceAccess)] : []),
              ...(chosenBrowsers.length
                ? [browsersCopy.session.launchSummary(chosenBrowsers.length)]
                : []),
              ...(tools.length ? [sessionToolsCopy.launchSummary(tools.length)] : []),
            ].join(" · ")}
          </small>
        </span>
      </summary>
      <div className="launch-extension-content">
        {coding && (
          <label className="agentbus-launch">
            <input
              type="checkbox"
              checked={busEnabled}
              onChange={(e) => setBusEnabled(e.target.checked)}
            />
            <span>
              <strong>{copy.agentbusLaunchLabel}</strong>
              <small>{copy.agentbusLaunchHint}</small>
            </span>
          </label>
        )}
        {coding && (
          <LaunchMcpChoices
            selection={agentpierTools}
            change={setAgentpierTools}
            modsAuthor={modsAuthor}
            changeModsAuthor={setModsAuthor}
          />
        )}
        <LaunchSshChoices
          selected={sshAccessIds}
          change={setSshAccessIds}
          sftp={coding}
        />
        {!profileId && <LaunchSecretChoices selected={secretIds} change={setSecretIds} />}
        {agentChoice && (
          <LaunchAgentChoices selected={agentAccessIds} change={setAgentAccessIds} />
        )}
        {deviceChoice && (
          <LaunchDeviceChoices
            devices={assignable}
            draft={deviceDraft}
            change={setDeviceDraft}
            tools={agentpierTools}
          />
        )}
        {browserChoice && ownBrowsers && (
          <LaunchBrowserChoices
            browsers={ownBrowsers}
            selected={browserIds}
            change={setBrowserIds}
            tools={agentpierTools}
          />
        )}
        <SessionToolSwitches
          tools={grantable}
          selected={tools}
          onChange={setToolAccess}
          hint={sessionToolsCopy.launchHint}
        />
      </div>
    </details>
  );
}
