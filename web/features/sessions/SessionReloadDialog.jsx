import React, { useEffect, useRef, useState } from "react";
import Modal from "../../components/Modal.jsx";
import CheckRow from "../../components/CheckRow.jsx";
import Icon from "../../components/Icon.jsx";
import LearnMore from "../../components/LearnMore.jsx";
import { sessionReloadCopy as copy } from "../../lib/i18n/messages/sessions.js";
import useSessionReload from "./useSessionReload.js";
import { routeLabel } from "../provider-connections/route-label.js";
import SessionToolSwitches from "../tools/SessionToolSwitches.jsx";
import { sessionToolsCopy } from "../../lib/i18n/messages/tools.js";
import { SESSION_TOOLS } from "../../../server/features/tools/session-tools.js";
import api from "../../lib/api.js";
import "./session-reload.css";

// A reload normally verifies the resumed conversation within a few seconds. One that
// still runs after this long is probably waiting in the terminal for the user to allow
// hooks or trust the project, so only then does the dialog switch to the terminal.
const TERMINAL_AFTER_MS = 10_000;

const stateTones = {
  waiting: "pending",
  reloading: "pending",
  completed: "ok",
  failed: "error",
};

export default function SessionReloadDialog({
  session,
  close,
  pending,
  openTerminal,
  switchAccount = false,
  // Ways out of a session that has ended and cannot resume (no native conversation).
  startNew,
  remove,
}) {
  const reload = useSessionReload(session, pending);
  const [interrupt, setInterrupt] = useState(false);
  const [targetAccountId, setTargetAccountId] = useState("");
  // REA and Craft Anything: a switch saves the grant at once, the reload attaches it.
  const [grant, setGrant] = useState(null),
    [saving, setSaving] = useState(false),
    [grantError, setGrantError] = useState("");
  const { data, busy, error } = reload;
  // A pushed grant replaces the one a switch requested.
  const pushedGrant = JSON.stringify(data?.tools?.granted ?? []);
  useEffect(() => setGrant(null), [pushedGrant]);
  // The callback changes with every render of the workspace; the timer must not restart.
  const openTerminalRef = useRef(openTerminal);
  useEffect(() => {
    openTerminalRef.current = openTerminal;
  });
  useEffect(() => {
    if (busy || data?.state !== "reloading") return undefined;
    const timer = setTimeout(() => openTerminalRef.current(), TERMINAL_AFTER_MS);
    return () => clearTimeout(timer);
  }, [busy, data?.state]);
  const validTarget =
    !switchAccount || data?.accountTargets?.some((a) => a.id === targetAccountId);
  const active = ["waiting", "reloading"].includes(data?.state);
  const needsInterrupt =
    data && !["idle", "stopped"].includes(data.activity?.state ?? data.activity);
  const choosing = data?.eligible && !active && !reload.pending;
  const granted = grant ?? data?.tools?.granted ?? [];
  const grantable = SESSION_TOOLS.filter(
    (id) => data?.tools?.available.includes(id) || granted.includes(id),
  );
  const changeGrant = async (next) => {
    setGrant(next);
    setSaving(true);
    setGrantError("");
    try {
      const path = `/sessions/${encodeURIComponent(session.id)}/tool-access`;
      await api(path, "PUT", { tools: next });
    } catch (failure) {
      setGrant(null);
      setGrantError(failure.message);
    } finally {
      setSaving(false);
    }
  };
  const target = switchAccount ? targetAccountId : undefined;
  // A reload starts with the grant saved last: none while a switch is still saving.
  const blocked = busy || saving;
  // An ended session without a verified conversation has no process to keep and
  // nothing to resume: say so and offer a new session in its folder or removal.
  const ended =
    data &&
    !data.eligible &&
    !active &&
    data.reason === "native-session-unverified" &&
    session.status !== "running";
  const actions = [
    choosing &&
      switchAccount &&
      data.state === "failed" &&
      (!data.targetAccountId || data.targetAccountId === data.accountId) && (
        <button
          key="retry-current"
          className="button secondary"
          disabled={blocked || (needsInterrupt && !interrupt)}
          onClick={() => reload.submit("now", interrupt)}
        >
          {copy.retryCurrent}
        </button>
      ),
    choosing && (
      <button
        key="queue"
        className="button secondary"
        disabled={blocked || !validTarget}
        onClick={() => reload.submit("when-idle", false, target)}
      >
        {copy.queue}
      </button>
    ),
    choosing && (
      <button
        key="now"
        className="button primary"
        disabled={blocked || !validTarget || (needsInterrupt && !interrupt)}
        onClick={() => reload.submit("now", interrupt, target)}
      >
        {switchAccount ? copy.switchNow : copy.now}
      </button>
    ),
    data?.state === "waiting" && (
      <button
        key="cancel"
        className="button secondary"
        disabled={busy}
        onClick={reload.cancel}
      >
        {copy.cancel}
      </button>
    ),
    reload.pending && (
      <button
        key="retry"
        className="button primary"
        disabled={blocked}
        onClick={() => reload.submit()}
      >
        {copy.retry}
      </button>
    ),
    ended && remove && (
      <button key="remove" className="button secondary" onClick={remove}>
        {copy.remove}
      </button>
    ),
    ended && startNew && (
      <button key="start-new" className="button primary" onClick={startNew}>
        {copy.startNew}
      </button>
    ),
    !data && error && (
      <button key="refresh" className="button secondary" onClick={reload.refresh}>
        {copy.refresh}
      </button>
    ),
  ].filter(Boolean);
  return (
    <Modal
      title={switchAccount ? copy.switchTitle : copy.title}
      close={close}
      className="session-reload-dialog"
      footer={actions.length ? actions : null}
    >
      <LearnMore hint={switchAccount ? copy.switchSummary : copy.hint}>
        {switchAccount && <p>{copy.switchDetails}</p>}
        <p>{copy.terminalHint}</p>
      </LearnMore>
      {!data && !error && <p role="status">{copy.loading}</p>}
      {error && (
        <p className="dialog-status dialog-status-error" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p className="dialog-status dialog-status-pending" role="status">
          {copy.submitting}
        </p>
      )}
      {/* Present from the first render, so filling it is announced. */}
      <div className="session-reload-route" role="status">
        {data?.routeChange && (
          <p className="dialog-status dialog-status-warning">
            {data.routeChange.to
              ? copy.routeChanged(
                  routeLabel(data.routeChange.from),
                  routeLabel(data.routeChange.to),
                )
              : copy.routeUnavailable(routeLabel(data.routeChange.from))}
          </p>
        )}
      </div>
      {data && ["waiting", "reloading", "completed", "failed"].includes(data.state) && (
        <p
          className={`dialog-status dialog-status-${stateTones[data.state]}`}
          role={data.state === "failed" ? "alert" : "status"}
        >
          {copy[data.state]}
        </p>
      )}
      {data?.modelFallback && ["reloading", "completed"].includes(data.state) && (
        <p className="dialog-status dialog-status-warning" role="status">
          {data.modelFallback.modelId
            ? copy.modelNotKept(data.modelFallback.displayed, data.modelFallback.modelId)
            : copy.modelNotKeptDefault(data.modelFallback.displayed)}
        </p>
      )}
      {data && !data.eligible && !active && (
        <p className="dialog-status" role="status">
          {ended
            ? copy.unverifiedStopped
            : data.reason === "native-session-unverified"
              ? copy.unverified
              : copy.unsupported}
        </p>
      )}
      {choosing && switchAccount && (
        <label>
          {copy.targetAccount}
          <select
            aria-label={copy.targetAccount}
            value={targetAccountId}
            onChange={(event) => setTargetAccountId(event.target.value)}
            disabled={busy}
          >
            <option value="" data-placeholder="">
              {copy.chooseAccount}
            </option>
            {(data.accountTargets || []).map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
          {!data.accountTargets?.length && (
            <span className="dialog-hint">{copy.noAccounts}</span>
          )}
        </label>
      )}
      {choosing && needsInterrupt && (
        <>
          <p className="dialog-hint">{copy.uncertain}</p>
          <CheckRow
            title={copy.interrupt}
            checked={interrupt}
            onChange={(event) => setInterrupt(event.target.checked)}
            disabled={busy}
          />
        </>
      )}
      {data?.eligible && !active && (
        <SessionToolSwitches
          tools={grantable}
          selected={granted}
          onChange={changeGrant}
          disabled={saving}
          hint={sessionToolsCopy.reloadHint}
          notes={Object.fromEntries(
            grantable
              .filter((id) => !data.tools.available.includes(id))
              .map((id) => [id, sessionToolsCopy.reloadUnavailable]),
          )}
        />
      )}
      {grantError && (
        <p className="dialog-status dialog-status-error" role="alert">
          {grantError}
        </p>
      )}
      <button className="button secondary session-reload-terminal" onClick={openTerminal}>
        <Icon name="terminal" size={16} />
        {copy.openTerminal}
      </button>
    </Modal>
  );
}
