import "./launch-dialog.css";
import useResource from "../../lib/useResource.js";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import LaunchMcpChoices from "../mcp/LaunchMcpChoices.jsx";
import LaunchSshChoices from "../ssh/LaunchSshChoices.jsx";
import LaunchSecretChoices from "../secrets/LaunchSecretChoices.jsx";
import LaunchAgentChoices from "../session-talk/LaunchAgentChoices.jsx";
import { sessionTalkCopy } from "../../lib/i18n/messages/session-talk.js";
import LaunchDeviceChoices from "../devices/LaunchDeviceChoices.jsx";
import { useAssignableDevices } from "../devices/useSessionDevices.js";
import LaunchBrowserChoices from "../browsers/LaunchBrowserChoices.jsx";
import useBrowsers from "../browsers/useBrowsers.js";
import { browsersCopy } from "../../lib/i18n/messages/browsers.js";
import {
  grantsAnything,
  launchSummary,
  noAccess,
} from "../devices/session-device-access.js";
import useAssistantFeature from "../assistants/useAssistantFeature.js";
import { secretsCopy } from "../../lib/i18n/messages/secrets.js";
import useLaunchAccess from "./useLaunchAccess.js";
import LaunchAccessFields from "./LaunchAccessFields.jsx";
import CliVersionNotice from "../tools/CliVersionNotice.jsx";
import { refusedCli } from "../tools/cli-refusal.js";
import StopSignIn, { signInOf } from "./StopSignIn.jsx";
import { connectionCopy } from "../../lib/i18n/messages/connections.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { launchDialogCopy as copy } from "../../lib/i18n/messages/sessions.js";
import React, { useState } from "react";
import api from "../../lib/api.js";
import { names } from "../../lib/providers.js";
import Icon from "../../components/Icon.jsx";
import Modal from "../../components/Modal.jsx";
import AsyncForm from "../../components/AsyncForm.jsx";
import DirectoryPicker from "../directories/DirectoryPicker.jsx";
import AnchoredSelect from "../../components/AnchoredSelect.jsx";
import {
  defaultLaunchMode,
  launchModes,
  rememberLaunchMode,
  rememberedLaunchMode,
  unattendedLaunchMode,
} from "./launch-modes.js";
import {
  profileLaunchAccess,
  rememberLaunchChoice,
  rememberLaunchFolder,
  rememberedLaunchFolder,
} from "./launch-preferences.js";
import { launchModeCopy, profileModeName } from "./launch-mode-copy.js";
import { ticketStartCopy } from "../../lib/i18n/messages/tickets.js";
import { startRefusal, ticketStartPath } from "../projects/ticket-list.js";
import { isCodingCli } from "../../../server/features/clis/catalog.js";
const modeCopy = launchModeCopy;
export default function LaunchDialog({
  state,
  tool,
  initialCwd,
  initialProfile,
  initialAccess,
  close,
  created,
  update,
  ticket,
}) {
  // A ticket starts in its project's folder with a coding CLI and the server's task:
  // no folder, shell or task profile to choose.
  const launchState = ticket
    ? { ...state, tools: state.tools.filter((item) => isCodingCli(item.id)) }
    : state;
  const [again, setAgain] = useState(Boolean(ticket?.again));
  const access = useLaunchAccess(
    launchState,
    initialProfile?.config.cliTool || tool,
    initialProfile,
    initialAccess,
  );
  const profiles = useResource(
    access.tool === "shell" || ticket ? null : "/pipeline-profiles",
  );
  const [profileId, setProfileId] = useState(initialProfile?.id || ""),
    [params, setParams] = useState({});
  const profile = profiles.data?.profiles?.find((item) => item.id === profileId);
  const profileReady = !profileId || Boolean(profile?.enabled);
  const profileCli = profile?.config.cliTool === access.tool;
  function chooseProfile(id) {
    const selected = profiles.data?.profiles?.find((item) => item.id === id);
    setProfileId(id);
    setParams({});
    // A task-profile launch cannot be sandboxed (LaunchAccessFields disables the
    // picker for it), so a sandbox profile chosen before this must not survive
    // into a request that will not carry it.
    access.setNonoProfile(null);
    access.chooseTool(selected?.config.cliTool || access.tool);
    if (selected) {
      access.chooseAccess(profileLaunchAccess(launchState, selected.config), false);
      access.setModel(selected.config.models.default);
      access.setNativeModel(selected.config.models.default);
    }
    if (selected) chooseMode("profile");
    else preselectMode(access.tool);
  }
  // A remembered mode only preselects plain launches. With a task profile the
  // profile's own permission mode stays in charge: its CLI keeps "profile", and
  // another CLI falls back to the built-in default, never to a remembered
  // unattended mode that would override the profile at launch.
  function preselectMode(tool, selectedProfile = null) {
    if (selectedProfile) {
      chooseMode(
        selectedProfile.config.cliTool === tool ? "profile" : defaultLaunchMode(tool),
      );
      return;
    }
    const remembered = rememberedLaunchMode(tool);
    chooseMode(remembered || defaultLaunchMode(tool), Boolean(remembered));
  }
  function chooseMode(mode, remembered = false) {
    setLaunchMode(mode);
    setModeRemembered(remembered);
  }
  // An explicit folder (a project's "new session") wins; otherwise the folder of
  // the last launch, then the configured default folder.
  const [rememberedCwd] = useState(() => (initialCwd ? null : rememberedLaunchFolder()));
  const [cwd, setCwd] = useState(
      initialCwd || rememberedCwd || state.defaultCwd || state.home || "",
    ),
    [browse, setBrowse] = useState(false),
    [name, setName] = useState(initialProfile?.name || ""),
    [launchMode, setLaunchMode] = useState(() =>
      initialProfile
        ? "profile"
        : rememberedLaunchMode(access.tool) || defaultLaunchMode(access.tool),
    ),
    [modeRemembered, setModeRemembered] = useState(
      () => !initialProfile && Boolean(rememberedLaunchMode(access.tool)),
    ),
    [busEnabled, setBusEnabled] = useState(true),
    [agentpierTools, setAgentpierTools] = useState(true),
    [sshAccessIds, setSshAccessIds] = useState([]),
    // Secrets beyond the session project's own; a task-profile launch takes none.
    [secretIds, setSecretIds] = useState([]),
    // Agents the session may talk to (coding CLIs only); a task-profile launch takes none.
    [agentAccessIds, setAgentAccessIds] = useState([]),
    // Android devices the session may use (coding CLIs only, while this host offers
    // devices); a task-profile launch takes none.
    [deviceDraft, setDeviceDraft] = useState(noAccess),
    // Browsers the session may use besides its project's (coding CLIs only).
    [browserIds, setBrowserIds] = useState([]),
    [refused, setRefused] = useState(null),
    // The account's open sign-in session that refused the start (SESSION_LOGIN_OPEN).
    [signIn, setSignIn] = useState(null),
    [signInStopped, setSignInStopped] = useState(0);
  const selectedTool = access.tool;
  const cliRemembered = access.toolRemembered && !profileId;
  const cwdRemembered = Boolean(rememberedCwd) && cwd === rememberedCwd;
  const coding = selectedTool !== "shell";
  const agentsEnabled = useAssistantFeature().enabled === true;
  const agentChoice = agentsEnabled && isCodingCli(selectedTool) && !profileId;
  const agentIds = agentChoice ? agentAccessIds : [];
  const assignable = useAssignableDevices();
  const deviceChoice = Boolean(assignable) && isCodingCli(selectedTool) && !profileId;
  const deviceAccess = deviceChoice && grantsAnything(deviceDraft) ? deviceDraft : null;
  const browserChoice = isCodingCli(selectedTool) && !profileId;
  const ownBrowsers = useBrowsers(browserChoice).view?.browsers ?? null;
  const chosenBrowsers = browserChoice && ownBrowsers ? browserIds : [];
  const modeDescription =
    launchMode === "profile"
      ? copy.profileModeDescription(
          profileModeName(
            profile?.config.cliTool,
            profile?.config.permissions.mode || "",
          ),
        )
      : launchMode === "default"
        ? copy.nativeModeDescription
        : modeCopy(selectedTool, launchMode)[1];
  const unattended = unattendedLaunchMode(selectedTool, launchMode);
  return (
    <Modal
      title={
        browse
          ? commonCopy.workingDirectory
          : ticket
            ? ticketStartCopy.sessionTitle(ticket.key)
            : commonCopy.newSession
      }
      close={close}
      className={`launch-dialog${coding ? "" : " launch-dialog-shell"}`}
    >
      <div className="launch-dialog-body">
        {browse ? (
          <DirectoryPicker
            initialPath={cwd || state.home}
            cancel={() => setBrowse(false)}
            choose={(path) => {
              setCwd(path);
              setBrowse(false);
            }}
          />
        ) : (
          <AsyncForm
            close={close}
            button={again ? ticketStartCopy.again : commonCopy.startSession}
            disabled={!access.ready || !profileReady}
            resetError={signInStopped}
            submit={async () => {
              if (!access.ready) throw Error(connectionCopy.chooseAccess);
              if (!profileReady) throw Error(copy.profileUnavailable);
              const body = {
                name:
                  name.trim() ||
                  profile?.name ||
                  `${names[access.tool] || "Terminal"} · ${cwd.split("/").filter(Boolean).at(-1) || "Workspace"}`,
                ...access.body,
                cwd,
                launchMode,
                agentbus: coding && busEnabled,
                sshAccessIds,
                ...(secretIds.length ? { secretIds } : {}),
                ...(agentIds.length ? { agentAccessIds: agentIds } : {}),
                ...(deviceAccess ? { deviceAccess } : {}),
                ...(chosenBrowsers.length
                  ? { browserAccess: { browserIds: chosenBrowsers } }
                  : {}),
                agentpierTools: coding ? agentpierTools : false,
                ...(access.nonoProfile ? { nonoProfile: access.nonoProfile } : {}),
              };
              if (ticket) {
                const { cwd: _cwd, name: _name, ...session } = body;
                const result = await api(ticketStartPath(ticket.projectId), "POST", {
                  source: ticket.source,
                  key: ticket.key,
                  kind: "session",
                  again,
                  session: name.trim() ? { ...session, name: name.trim() } : session,
                }).catch((error) => {
                  if (refusedCli(error)) setRefused(refusedCli(error));
                  setSignIn(signInOf(error));
                  // Already started elsewhere: the next submit starts it again.
                  if (startRefusal(error) === "started") setAgain(true);
                  throw error;
                });
                rememberLaunchChoice(access.tool, access.accessId, {
                  picked: access.accessPicked,
                  modelId: access.modelId,
                });
                rememberLaunchMode(access.tool, launchMode);
                return created(result.session);
              }
              const result = await (
                profile
                  ? api(`/pipeline-profiles/${profile.id}/launch`, "POST", {
                      name: body.name,
                      cwd,
                      params,
                      access: {
                        ...access.body,
                        ...(access.connection
                          ? {
                              accountId: profileCli
                                ? profile.config.accountId
                                : access.accounts.find(
                                    (item) => !item.internal && !item.provider,
                                  )?.id,
                            }
                          : {}),
                      },
                      ...(launchMode !== "profile" ? { launchMode } : {}),
                      agentbus: body.agentbus,
                      agentpierTools: body.agentpierTools,
                      sshAccessIds,
                    })
                  : api("/sessions", "POST", body)
              ).catch((error) => {
                // An outdated CLI keeps the dialog open with its update action, an
                // unsupported one with what to install.
                if (refusedCli(error)) setRefused(refusedCli(error));
                setSignIn(signInOf(error));
                throw error;
              });
              if (!profile)
                rememberLaunchChoice(access.tool, access.accessId, {
                  picked: access.accessPicked,
                  modelId: access.modelId,
                });
              rememberLaunchFolder(cwd);
              if (!profile && coding) rememberLaunchMode(access.tool, launchMode);
              await created(result.session || result);
            }}
          >
            <p className="field-description">
              {ticket
                ? ticketStartCopy.sessionDescription(ticket.title)
                : coding
                  ? copy.codingSessionDescription
                  : copy.shellSessionDescription}
            </p>
            <div className="launch-columns">
              <section
                className="launch-section"
                aria-labelledby="launch-session-heading"
              >
                <h3 id="launch-session-heading">{copy.sessionSection}</h3>
                <label>
                  {connectionCopy.cli}
                  <AnchoredSelect
                    label={connectionCopy.cli}
                    describedBy={cliRemembered ? "launch-cli-remembered" : undefined}
                    value={access.tool}
                    required
                    options={access.tools.map((item) => ({
                      value: item.id,
                      label: names[item.id] || item.name,
                    }))}
                    onChange={(value) => {
                      if (value === access.tool) return;
                      access.chooseTool(value);
                      preselectMode(
                        value,
                        value === "shell" || !profileId
                          ? null
                          : profile || initialProfile,
                      );
                      if (value === "shell") {
                        setProfileId("");
                        setParams({});
                      }
                    }}
                  />
                </label>
                {cliRemembered && (
                  <p className="field-description" id="launch-cli-remembered">
                    {copy.rememberedFromLastSession}
                  </p>
                )}
                <CliVersionNotice
                  tool={state.tools.find((item) => item.id === access.tool)}
                  refused={refused}
                  update={update}
                />
                {signIn && (
                  <StopSignIn
                    sessionId={signIn}
                    onStopped={() => {
                      setSignIn(null);
                      setSignInStopped((value) => value + 1);
                    }}
                  />
                )}
                {!ticket && (
                  <label>
                    {commonCopy.workingDirectory}
                    <div className="input-action">
                      <input
                        aria-label={commonCopy.workingDirectory}
                        aria-describedby={
                          cwdRemembered ? "launch-cwd-remembered" : undefined
                        }
                        value={cwd}
                        required
                        onChange={(e) => setCwd(e.target.value)}
                        placeholder={connectionCopy.directoryPlaceholder}
                      />
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={commonCopy.chooseDirectory}
                        onClick={() => setBrowse(true)}
                      >
                        <Icon name="folder" />
                      </button>
                    </div>
                  </label>
                )}
                {!ticket && cwdRemembered && (
                  <p className="field-description" id="launch-cwd-remembered">
                    {copy.rememberedFromLastSession}
                  </p>
                )}
                <label>
                  {copy.sessionNameLabel}
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={100}
                    placeholder={copy.sessionNamePlaceholder}
                  />
                </label>
                {coding && !ticket && (
                  <>
                    <label>
                      {copy.taskProfile}
                      <AnchoredSelect
                        label={copy.taskProfile}
                        value={profileId}
                        disabled={profiles.loading}
                        onChange={chooseProfile}
                        options={[
                          { value: "", label: copy.noTaskProfile },
                          ...(profiles.data?.profiles || []).map((item) => ({
                            value: item.id,
                            label: item.name,
                            disabled:
                              !item.enabled ||
                              !access.tools.some(
                                (tool) => tool.id === item.config.cliTool,
                              ),
                          })),
                        ]}
                      />
                    </label>
                    <ErrorMessage
                      error={
                        profiles.error ||
                        (!profiles.loading && !profileReady
                          ? copy.profileUnavailable
                          : "")
                      }
                    />
                    {profiles.error && (
                      <button type="button" onClick={profiles.refresh}>
                        {commonCopy.retry}
                      </button>
                    )}
                    {profile && (
                      <p className="field-description">{copy.profileSessionHint}</p>
                    )}
                    {profile?.config.prompts.params.map((param) => (
                      <label key={param.key}>
                        {param.label}
                        <input
                          required={param.required}
                          value={params[param.key] || ""}
                          onChange={(event) =>
                            setParams({ ...params, [param.key]: event.target.value })
                          }
                        />
                      </label>
                    ))}
                  </>
                )}
              </section>
              <section
                className="launch-section"
                aria-labelledby="launch-execution-heading"
              >
                <h3 id="launch-execution-heading">{copy.executionSection}</h3>
                <LaunchAccessFields
                  access={access}
                  taskProfileSelected={Boolean(profileId)}
                  onAccessChange={(value) => {
                    access.chooseAccess(value);
                  }}
                />
                {coding && (
                  <label>
                    {commonCopy.launchMode}
                    <AnchoredSelect
                      label={commonCopy.launchMode}
                      describedBy="launch-mode-description"
                      value={launchMode}
                      disabled={!selectedTool}
                      onChange={(mode) => chooseMode(mode)}
                      options={[
                        ...(profileCli
                          ? [
                              {
                                value: "profile",
                                label: copy.profileMode(
                                  profileModeName(
                                    profile.config.cliTool,
                                    profile.config.permissions.mode,
                                  ),
                                ),
                              },
                            ]
                          : []),
                        {
                          value: "default",
                          label: copy.nativeModeOption,
                        },
                        ...launchModes(selectedTool).map((value) => ({
                          value,
                          label: modeCopy(selectedTool, value)[0],
                        })),
                      ]}
                    />
                  </label>
                )}
                {coding && (
                  <div
                    className={`form-note${unattended ? " launch-mode-warning" : ""}`}
                    id="launch-mode-description"
                    aria-live="polite"
                  >
                    <Icon name="shield" />
                    <span>
                      {modeDescription}
                      {modeRemembered && (
                        <span className="launch-mode-remembered">
                          {copy.rememberedFromLastSession}
                        </span>
                      )}
                    </span>
                  </div>
                )}
              </section>
            </div>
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
                  />
                )}
                <LaunchSshChoices
                  selected={sshAccessIds}
                  change={setSshAccessIds}
                  sftp={coding}
                />
                {!profileId && (
                  <LaunchSecretChoices selected={secretIds} change={setSecretIds} />
                )}
                {agentChoice && (
                  <LaunchAgentChoices
                    selected={agentAccessIds}
                    change={setAgentAccessIds}
                  />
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
              </div>
            </details>
          </AsyncForm>
        )}
      </div>
    </Modal>
  );
}
