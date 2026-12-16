import React, { useId, useRef, useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import Modal from "../../components/Modal.jsx";
import PermissionList from "../../components/PermissionList.jsx";
import api from "../../lib/api.js";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import {
  changedFileItems,
  hookItems,
  modName,
  permissionItems,
  wideningItems,
} from "./mods-model.js";

const one = (id) => `/mods/${encodeURIComponent(id)}`;

/**
 * The owner's decision on a mod's pending request: what is new (the widening in
 * words, the changed files), the fixed statements on what a mod's server part can do,
 * the requested permissions in plain words with the new ones marked, the tools, and
 * **Reject** and **Approve**. Approve names the revision shown here; when the request
 * changed meanwhile (MOD_PENDING_CHANGED) the dialog says so and shows the new
 * request, which `mod` (from the live list) already holds once the list is read again.
 * Everything the mod names is plain text.
 */
export default function ModApprovalDialog({ mod, opened, mods, close, openDocs }) {
  const copy = modsCopy.approval;
  const id = useId();
  const top = useRef(null);
  // The revision the owner is reading: captured when the dialog opened, and again
  // only when the owner chooses Review new version. Approve sends this one.
  const [captured, setCaptured] = useState(opened),
    [busy, setBusy] = useState(""),
    [error, setError] = useState("");
  const pending = mod?.pending ?? null;
  if (!pending)
    return (
      <Modal
        title={copy.goneTitle}
        close={close}
        className="mods-approval"
        footer={
          <button type="button" className="button primary" onClick={close}>
            {copy.close}
          </button>
        }
      >
        <p role="status">{copy.gone}</p>
      </Modal>
    );
  const stale = pending.revision !== captured;
  const reviewAgain = () => {
    setError("");
    setCaptured(pending.revision);
    top.current?.closest(".dialog-body")?.scrollTo?.({ top: 0 });
  };
  const manifest = pending.manifest ?? {};
  const name = modName({ ...mod, manifest });
  const widening = wideningItems(pending, modsCopy);
  const files = changedFileItems(pending, modsCopy);
  const permissions = permissionItems(manifest, modsCopy, pending.widening);
  const hooks = hookItems(manifest, modsCopy, pending.widening, pending.hookNotes);
  const tools = Array.isArray(manifest.tools) ? manifest.tools : [];
  const newTools = new Set(
    (pending.widening ?? [])
      .filter((entry) => String(entry).startsWith("tool:"))
      .map((entry) => String(entry).slice("tool:".length)),
  );
  const decide = async (verb) => {
    setBusy(verb);
    setError("");
    try {
      await mods.act(`${verb}:${mod.id}`, () =>
        api(
          `${one(mod.id)}/${verb}`,
          "POST",
          verb === "approve" ? { revision: captured } : undefined,
        ),
      );
      close();
    } catch (failure) {
      if (failure.code === "MOD_PENDING_CHANGED") {
        // The newer request shows with the notice once the list is read again; the
        // message stays only if the list still shows the revision that was refused.
        const fresh = await mods.refresh();
        const now = fresh?.mods?.find?.((one) => one.id === mod.id)?.pending?.revision;
        if (!now || now === captured) setError(copy.changed);
      } else setError(failure.message);
    } finally {
      setBusy("");
    }
  };
  return (
    <Modal
      title={mod.revision ? copy.titleChange(name) : copy.titleNew(name)}
      close={close}
      closeDisabled={Boolean(busy)}
      className="mods-approval"
      footer={
        <>
          <button
            type="button"
            className="button secondary"
            disabled={Boolean(busy)}
            onClick={() => decide("reject")}
          >
            {copy.reject}
          </button>
          {stale ? (
            <button
              type="button"
              className="button primary"
              disabled={Boolean(busy)}
              onClick={reviewAgain}
            >
              {copy.reviewNew}
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              disabled={Boolean(busy)}
              onClick={() => decide("approve")}
            >
              {copy.approve}
            </button>
          )}
        </>
      }
    >
      <div ref={top} />
      {stale && (
        <p className="mods-approval-notice" role="alert">
          {copy.newVersion}
        </p>
      )}
      <div className="mods-approval-statements">
        <p>{copy.statementProcess}</p>
        <p>{copy.statementLimits}</p>
        {manifest.web && <p>{copy.statementWeb}</p>}
        {manifest.permissions?.includes("sessions.start") && (
          <p className="mods-approval-cost">{copy.statementCost}</p>
        )}
      </div>
      <h3 id={`${id}-new`}>{copy.whatIsNew}</h3>
      {widening.length ? (
        <ul className="mods-approval-list" aria-labelledby={`${id}-new`}>
          {widening.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : (
        <p className="mods-muted">{copy.nothingNew}</p>
      )}
      <h3 id={`${id}-permissions`}>{copy.permissions}</h3>
      {permissions.length ? (
        <div className="mods-approval-permissions">
          <PermissionList
            labelledBy={`${id}-permissions`}
            items={permissions.map((item) => [
              item.key,
              <span key={item.key} className="mods-permission">
                <span>{item.label}</span>
                <small>{item.detail}</small>
                {item.isNew && <span className="mods-new">{copy.newMark}</span>}
              </span>,
            ])}
          />
        </div>
      ) : (
        <p className="mods-muted">{modsCopy.detail.noPermissions}</p>
      )}
      <h3 id={`${id}-tools`}>{copy.tools}</h3>
      {tools.length ? (
        <ul className="mods-approval-list" aria-labelledby={`${id}-tools`}>
          {tools.map((tool) => (
            <li key={String(tool.name)}>
              <span>{String(tool.name)}</span>
              {tool.description ? <small>{String(tool.description)}</small> : null}
              {newTools.has(String(tool.name)) && (
                <span className="mods-new">{copy.newMark}</span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mods-muted">{copy.noTools}</p>
      )}
      {hooks.length > 0 && (
        <>
          <GroupLabel
            id={`${id}-hooks`}
            as="h3"
            action={
              openDocs && {
                label: modsCopy.docs.aboutEvents,
                onClick: () => openDocs("hooks"),
              }
            }
          >
            {modsCopy.hooks.title}
          </GroupLabel>
          <ul className="mods-approval-list" aria-labelledby={`${id}-hooks`}>
            {hooks.map((item) => (
              <li key={item.key}>
                <span>{item.label}</span>
                {item.detail ? <small>{item.detail}</small> : null}
                {item.note ? <small>{item.note}</small> : null}
                {item.isNew && <span className="mods-new">{copy.newMark}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <h3 id={`${id}-files`}>{copy.files}</h3>
      {files.length ? (
        <ul className="mods-approval-list mods-files" aria-labelledby={`${id}-files`}>
          {files.map((file) => (
            <li key={`${file.kind}:${file.path}`}>
              {file.kind && <small>{file.kind}</small>}
              <code>{file.path}</code>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mods-muted">{copy.noFiles}</p>
      )}
      <ErrorMessage error={error} />
    </Modal>
  );
}
