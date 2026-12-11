import React, { lazy, Suspense, useMemo, useState } from "react";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { mcpCopy } from "../../lib/i18n/messages/mcp.js";
import { sessionReloadCopy } from "../../lib/i18n/messages/sessions.js";
import { sshCopy } from "../../lib/i18n/messages/ssh.js";
import { sessionTalkCopy } from "../../lib/i18n/messages/session-talk.js";
import { cliDefinition, isCodingCli } from "../../../server/features/clis/catalog.js";
import { usePageAction } from "../../app/page-action.js";
import { talkEligibleSession } from "../session-talk/talk-eligible.js";
import useAssistantFeature from "../assistants/useAssistantFeature.js";
import { devicesCopy } from "../../lib/i18n/messages/devices.js";
import { deviceEligibleSession } from "../devices/session-device-access.js";
import { useAssignableDevices } from "../devices/useSessionDevices.js";
import { browsersCopy } from "../../lib/i18n/messages/browsers.js";
import { useAppNavigate, useCrossLink } from "../../app/cross-link.js";
import { sessionBrowserIds } from "../browsers/browser-view.js";
import { browserLiveRoute } from "../browsers/routes.js";
import useSessionBrowsers from "../browsers/useSessionBrowsers.js";

const SessionReloadDialog = lazy(() => import("./SessionReloadDialog.jsx"));
const SessionMcpDialog = lazy(() => import("../mcp/SessionMcpDialog.jsx"));
const SessionSshDialog = lazy(() => import("../ssh/SessionSshDialog.jsx"));
const SessionAgentAccessDialog = lazy(
  () => import("../session-talk/SessionAgentAccessDialog.jsx"),
);
const SessionDevicesDialog = lazy(() => import("../devices/SessionDevicesDialog.jsx"));
const SessionBrowsersDialog = lazy(() => import("../browsers/SessionBrowsersDialog.jsx"));

/**
 * A session's own actions (reload, account switch, MCP tools, SSH, agent access,
 * Android devices, browsers, the live view of its one browser, rename
 * and stop or remove) with the dialogs they open. The page header shows `items` as icon buttons,
 * a pane header lists them in its ⋯ menu. A dialog belongs to the session it was
 * opened for: a new session identity closes it.
 */
export default function useSessionActions({ session, action, reloadable, openTerminal }) {
  const [sshSession, setSshSession] = useState(null);
  const [mcpSession, setMcpSession] = useState(null);
  const [agentSession, setAgentSession] = useState(null);
  const [deviceSession, setDeviceSession] = useState(null);
  const [browserSession, setBrowserSession] = useState(null);
  const [reloadSession, setReloadSession] = useState(null);
  const [switchAccount, setSwitchAccount] = useState(false);
  const sessionIdentity = JSON.stringify([
    session.id,
    session.deliveryAccountId || session.accountId,
    session.tool,
    session.createdAt,
  ]);
  const pendingReload = useMemo(
    () => ({ current: null, identity: sessionIdentity }),
    [sessionIdentity],
  );
  const running = session.status === "running";
  // Agent access (session-talk) for running coding sessions while agents are on. ⌘K
  // requests `session-agent-access:<id>` before it navigates; the request waits (10 s,
  // page-action.js) until this very session's hook is mounted and takes it.
  const agentsEnabled = useAssistantFeature().enabled === true;
  const talk = agentsEnabled && talkEligibleSession(session);
  usePageAction(
    `session-agent-access:${session.id}`,
    () => setAgentSession(sessionIdentity),
    talk,
  );
  // Android devices for running coding sessions while this host offers devices (the
  // components are installed and the host can run them); ⌘K requests
  // `session-devices:<id>` the same way.
  const eligible = deviceEligibleSession(session);
  const devices = Boolean(useAssignableDevices(eligible)) && eligible;
  usePageAction(
    `session-devices:${session.id}`,
    () => setDeviceSession(sessionIdentity),
    devices,
  );
  // Browsers for the same sessions, on every host (the dialog points to Browsers when
  // there is none yet); ⌘K requests `session-browsers:<id>`.
  usePageAction(
    `session-browsers:${session.id}`,
    () => setBrowserSession(sessionIdentity),
    eligible,
  );
  // A session that may use exactly one browser opens its live view straight away
  // (topic `session.browsers:<id>`); with several, the Browsers dialog lists them.
  const navigate = useAppNavigate();
  const crossLink = useCrossLink();
  const browserIds = sessionBrowserIds(
    useSessionBrowsers(eligible ? session.id : null).data,
  );
  const liveRoute =
    eligible && browserIds.length === 1
      ? crossLink(browserLiveRoute(browserIds[0]))
      : null;
  // ⌘K "<session> · …" (session-action-entries.js) requests these for this session.
  const askReload = (switching) => {
    setSwitchAccount(switching);
    setReloadSession(sessionIdentity);
  };
  const switchable =
    reloadable &&
    isCodingCli(session.tool) &&
    cliDefinition(session.tool).capabilities.accountTransfer &&
    !session.provider &&
    !session.access?.providerConnectionId;
  const headless = Boolean(session.pipeline?.headless);
  usePageAction(`session-reload:${session.id}`, () => askReload(false), reloadable);
  // REA and Craft Anything are granted in the reload dialog (SessionReloadDialog.jsx).
  usePageAction(
    `session-tools:${session.id}`,
    () => askReload(false),
    reloadable && isCodingCli(session.tool),
  );
  usePageAction(
    `session-switch-account:${session.id}`,
    () => askReload(true),
    switchable,
  );
  usePageAction(
    `session-mcp:${session.id}`,
    () => setMcpSession(sessionIdentity),
    Boolean(session.agentpierTools),
  );
  usePageAction(
    `session-stop:${session.id}`,
    () => action("stop", session),
    running && !headless,
  );
  usePageAction(
    `session-remove:${session.id}`,
    () => action("remove", session),
    !running,
  );
  const items = [];
  if (reloadable)
    items.push({
      id: "reload",
      label: sessionReloadCopy.title,
      title: sessionReloadCopy.title,
      icon: "refresh",
      run: () => askReload(false),
    });
  if (switchable)
    items.push({
      id: "switch-account",
      label: sessionReloadCopy.switchTitle,
      title: sessionReloadCopy.switchTitle,
      icon: "users",
      run: () => askReload(true),
    });
  if (session.agentpierTools)
    items.push({
      id: "mcp",
      label: mcpCopy.sessionTools,
      title: mcpCopy.sessionTools,
      icon: "shield",
      run: () => setMcpSession(sessionIdentity),
    });
  if (running && !session.pipeline?.headless && session.purpose !== "login")
    items.push({
      id: "ssh",
      label: sshCopy.title,
      title: sshCopy.title,
      icon: "link",
      run: () => setSshSession(sessionIdentity),
    });
  if (talk)
    items.push({
      id: "agent-access",
      label: sessionTalkCopy.dialog.title,
      title: sessionTalkCopy.dialog.title,
      icon: "talk",
      run: () => setAgentSession(sessionIdentity),
    });
  if (devices)
    items.push({
      id: "devices",
      label: devicesCopy.access.title,
      title: devicesCopy.access.title,
      icon: "phone",
      run: () => setDeviceSession(sessionIdentity),
    });
  if (eligible)
    items.push({
      id: "browsers",
      label: browsersCopy.session.title,
      title: browsersCopy.session.title,
      icon: "globe",
      run: () => setBrowserSession(sessionIdentity),
    });
  if (liveRoute && navigate)
    items.push({
      id: "browser-live",
      label: browsersCopy.session.openLive,
      title: browsersCopy.session.openLive,
      icon: "video",
      run: () => navigate(liveRoute),
    });
  items.push({
    id: "rename",
    label: commonCopy.renameSession,
    icon: "edit",
    run: () => action("rename", session),
  });
  items.push({
    id: running ? "stop" : "remove",
    label: running ? commonCopy.stopSession : commonCopy.removeSession,
    icon: running ? "stop" : "trash",
    disabled: running && Boolean(session.pipeline?.headless),
    run: () => action(running ? "stop" : "remove", session),
  });
  const dialogs = (
    <>
      {mcpSession === sessionIdentity && session.agentpierTools && (
        <Suspense fallback={<p role="status">{mcpCopy.loading}</p>}>
          <SessionMcpDialog
            session={session}
            close={() => setMcpSession(null)}
            openReload={
              reloadable
                ? () => {
                    setMcpSession(null);
                    setSwitchAccount(false);
                    setReloadSession(sessionIdentity);
                  }
                : undefined
            }
          />
        </Suspense>
      )}
      {sshSession === sessionIdentity && running && !session.pipeline?.headless && (
        <Suspense fallback={<p role="status">{sshCopy.loading}</p>}>
          <SessionSshDialog
            key={sessionIdentity}
            session={session}
            close={() => setSshSession(null)}
            openReload={
              reloadable
                ? () => {
                    setSshSession(null);
                    setReloadSession(sessionIdentity);
                  }
                : undefined
            }
          />
        </Suspense>
      )}
      {agentSession === sessionIdentity && talk && (
        <Suspense fallback={<p role="status">{sessionTalkCopy.dialog.loading}</p>}>
          <SessionAgentAccessDialog
            key={sessionIdentity}
            session={session}
            close={() => setAgentSession(null)}
          />
        </Suspense>
      )}
      {deviceSession === sessionIdentity && devices && (
        <Suspense fallback={<p role="status">{devicesCopy.loading}</p>}>
          <SessionDevicesDialog
            key={sessionIdentity}
            session={session}
            close={() => setDeviceSession(null)}
          />
        </Suspense>
      )}
      {browserSession === sessionIdentity && eligible && (
        <Suspense fallback={<p role="status">{browsersCopy.session.loading}</p>}>
          <SessionBrowsersDialog
            key={sessionIdentity}
            session={session}
            close={() => setBrowserSession(null)}
          />
        </Suspense>
      )}
      {reloadSession === sessionIdentity && reloadable && (
        <Suspense fallback={<p role="status">{sessionReloadCopy.loading}</p>}>
          <SessionReloadDialog
            key={sessionIdentity}
            session={session}
            close={() => setReloadSession(null)}
            pending={pendingReload}
            switchAccount={switchAccount}
            startNew={() => {
              setReloadSession(null);
              action("launch", session);
            }}
            remove={() => {
              setReloadSession(null);
              action("remove", session);
            }}
            openTerminal={() => {
              setReloadSession(null);
              openTerminal();
            }}
          />
        </Suspense>
      )}
    </>
  );
  // The reload notice reopens the dialog as it was last opened.
  const openReload = () => setReloadSession(sessionIdentity);
  return { items, dialogs, openReload, sessionIdentity };
}
