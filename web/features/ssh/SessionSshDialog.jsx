import React, { useEffect, useRef, useState } from "react";
import Modal from "../../components/Modal.jsx";
import LearnMore from "../../components/LearnMore.jsx";
import Icon from "../../components/Icon.jsx";
import api from "../../lib/api.js";
import { readBefore } from "../../lib/read-stamps.js";
import useSshAccesses from "./useSshAccesses.js";
import GrantPicker, { grantDialogClass } from "../../components/GrantPicker.jsx";
import { setGrant } from "../../components/grant-picker.js";
import { sshGrantEntries } from "./ssh-grant-entries.js";
import SshCopy from "./SshCopy.jsx";
import SessionSshAgentStatus from "./SessionSshAgentStatus.jsx";
import { sshCopy as copy } from "../../lib/i18n/messages/ssh.js";
import { sshProjectCopy as projectCopy } from "../../lib/i18n/messages/ssh-projects.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import "./ssh.css";
import { connectionsRoute, connectionsRoutePath } from "../connections/routes.js";
const toolTones = {
  ready: "ok",
  starting: "pending",
  "reload-required": "warning",
  unavailable: "neutral",
};
export default function SessionSshDialog({ session, close, openReload }) {
  const path = `/sessions/${encodeURIComponent(session.id)}/ssh-accesses`;
  const { data, setData, error: loadError, reload } = useSshAccesses(path);
  const [selected, setSelected] = useState([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (data) setSelected(data.assignedIds);
  }, [data]);
  const dirty =
    data &&
    (selected.length !== data.assignedIds.length ||
      selected.some((id) => !data.assignedIds.includes(id)));
  const [tools, setTools] = useState(null);
  const [agent, setAgent] = useState(null);
  // When the server read the state that the last push showed: a load or save answer
  // read before it (a slow save) does not bring "starting", an older agent status or
  // old aliases back.
  const pushedAt = useRef(null);
  useEffect(() => {
    if (!data || readBefore(data, pushedAt.current)) return;
    setTools(data.tools);
    setAgent(data.agent || null);
  }, [data]);
  // While the SSH tools start, and while the session has an SSH agent, the dialog
  // follows the live `job.ssh-tools:<id>` topic: the server samples it until the CLI's
  // SSH server is ready and pushes the agent's state and aliases when they change. Only
  // the tools and the agent are taken, so unsaved choices stay. A read the channel
  // could not push shows.
  const starting = tools?.state === "starting";
  const following = starting || session.sshAgent?.enabled === true;
  const progress = useLiveTopic(following ? `job.ssh-tools:${session.id}` : null);
  useEffect(() => {
    const pushed = progress.data;
    if (!pushed?.tools && !pushed?.agent) return;
    pushedAt.current = progress.readAt;
    if (pushed.tools) setTools(pushed.tools);
    if (pushed.agent) setAgent(pushed.agent);
  }, [progress.data, progress.readAt]);
  const shownError = error || (starting ? progress.error : "");

  const save = async () => {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const result = await api(path, "PUT", { accessIds: selected });
      if (mounted.current) {
        setData(result);
        setSaved(true);
      }
    } catch (err) {
      if (mounted.current) setError(err.message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const state = tools?.state || "unavailable";
  // A sandboxed session gets SSH tools, and with them its own agent for plain ssh,
  // only when it can reach an SSH access at its start (ssh-integration.js).
  const sandboxNoTools = Boolean(session.sandbox?.profile) && state === "reload-required";
  const change = (ids) => {
    setSelected(ids);
    setSaved(false);
  };
  const manage = (
    <a className="ssh-dialog-manage" href={connectionsRoutePath(connectionsRoute("ssh"))}>
      {data?.inheritedIds?.length ? projectCopy.manageProject : copy.manage}
    </a>
  );

  return (
    <Modal
      title={copy.title}
      close={() => {
        if (!busy) close();
      }}
      closeDisabled={busy}
      className={`ssh-dialog ${grantDialogClass}`}
      footer={
        data ? (
          <>
            {shownError ? (
              <p className="dialog-actions-note error" role="alert">
                {shownError}
              </p>
            ) : (
              (busy || saved) && (
                <p className="dialog-actions-note" role="status">
                  {busy ? copy.busy : copy.saved}
                </p>
              )
            )}
            <button className="button primary" disabled={busy} onClick={save}>
              {commonCopy.save}
            </button>
          </>
        ) : null
      }
    >
      <LearnMore hint={copy.sessionSummary}>
        <p>{copy.sessionHint}</p>
        <p>{copy.scope}</p>
        <p>{agent?.state === "ready" ? copy.agentOpenConnections : copy.revokeHint}</p>
      </LearnMore>
      {!data && !loadError && <p role="status">{copy.loading}</p>}
      {loadError && (
        <div className="dialog-status-action">
          <p className="dialog-status dialog-status-error" role="alert">
            {loadError}
          </p>
          <button className="button secondary" onClick={reload}>
            {commonCopy.retry}
          </button>
        </div>
      )}
      {data && (
        <>
          <div className="dialog-status-action">
            <p
              className={`dialog-status dialog-status-${toolTones[state]}`}
              role="status"
            >
              {
                {
                  ready: copy.toolsReady,
                  starting: copy.toolsStarting,
                  "reload-required": sandboxNoTools
                    ? copy.toolsReloadSandbox
                    : copy.toolsReload,
                  unavailable: copy.toolsUnavailable,
                }[state]
              }
            </p>
            {state === "reload-required" && openReload && (
              <button
                className="button secondary"
                disabled={busy || dirty}
                onClick={openReload}
              >
                {copy.reload}
              </button>
            )}
          </div>
          {state === "reload-required" && openReload && dirty && (
            <p className="dialog-hint" role="status">
              {copy.unsaved}
            </p>
          )}
          <GrantPicker
            entries={sshGrantEntries(data.accesses, {
              selected,
              inherited: data.inheritedIds || [],
              onRemoveExplicit: (id) => change(setGrant(selected, id, false)),
              copy,
              projectCopy,
            })}
            selected={selected}
            onChange={change}
            typeLabel={copy.grantType}
            listLabel={copy.title}
            disabled={busy}
            emptyText={copy.empty}
            autoFocus
          >
            <SessionSshAgentStatus
              agent={agent}
              accesses={data.accesses}
              sandboxNoTools={sandboxNoTools}
            />
            {data.commands.length > 0 && (
              <details className="learn-more">
                <summary>
                  {copy.advanced}
                  <Icon name="down" size={14} />
                </summary>
                <div className="learn-more-body">
                  <p>
                    {copy.commandHint} <code>-- uname -a</code>
                  </p>
                  {data.commands.map((item) => (
                    <SshCopy
                      key={item.id}
                      label={`${copy.command} · ${data.accesses.find((access) => access.id === item.id)?.name || item.id}`}
                      text={item.command}
                      button={copy.copyCommand}
                    />
                  ))}
                </div>
              </details>
            )}
            {manage}
          </GrantPicker>
        </>
      )}
      {!data && manage}
    </Modal>
  );
}
