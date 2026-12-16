import React, { useId, useRef, useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import Modal from "../../components/Modal.jsx";
import api from "../../lib/api.js";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import {
  capabilityItems,
  changedFileItems,
  modName,
  wideningItems,
} from "./mods-model.js";

const one = (id) => `/mods/${encodeURIComponent(id)}`;

/**
 * The owner's decision on a mod's pending request, in this order: what the mod says
 * about itself (its description, labelled as the mod's words), the cost warning of a
 * mod that may start sessions, for a change what is new, then what it may do
 * (permissions and events in plain words, sensitive ones first, the new ones marked),
 * its tools, the changed files and AgentPier's standing statements on what a mod's
 * server part and web part can do. **Reject**, and for a new mod **Approve and turn
 * on** (approve, then enable; a failed enable leaves the approval standing and is
 * reported by `enableFailed`) beside the quieter **Approve only**; a change has
 * **Approve**. Approve names the revision shown here; when the request changed
 * meanwhile (MOD_PENDING_CHANGED) the dialog says so and shows the new request, which
 * `mod` (from the live list) already holds once the list is read again. Everything
 * the mod names is plain text.
 */
export default function ModApprovalDialog({
  mod,
  opened,
  mods,
  close,
  openDocs,
  enableFailed,
}) {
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
  const isNew = !mod.revision;
  const manifest = pending.manifest ?? {};
  const name = modName({ ...mod, manifest });
  const description = String(manifest.description || "");
  // "New mod" says nothing the title does not; only what comes with it is listed.
  const widening = wideningItems(
    { widening: (pending.widening ?? []).filter((entry) => entry !== "new") },
    modsCopy,
  );
  const files = changedFileItems(pending, modsCopy);
  const items = capabilityItems(manifest, modsCopy, pending.widening, pending.hookNotes);
  const tools = Array.isArray(manifest.tools) ? manifest.tools : [];
  const newTools = new Set(
    (pending.widening ?? [])
      .filter((entry) => String(entry).startsWith("tool:"))
      .map((entry) => String(entry).slice("tool:".length)),
  );
  const decide = async (verb, { enable = false } = {}) => {
    setBusy(enable ? "approve-enable" : verb);
    setError("");
    try {
      await mods.act(`${verb}:${mod.id}`, () =>
        api(
          `${one(mod.id)}/${verb}`,
          "POST",
          verb === "approve" ? { revision: captured } : undefined,
        ),
      );
    } catch (failure) {
      if (failure.code === "MOD_PENDING_CHANGED") {
        // The newer request shows with the notice once the list is read again; the
        // message stays only if the list still shows the revision that was refused.
        const fresh = await mods.refresh();
        const now = fresh?.mods?.find?.((one) => one.id === mod.id)?.pending?.revision;
        if (!now || now === captured) setError(copy.changed);
      } else setError(failure.message);
      setBusy("");
      return;
    }
    // Approved: the decision stands whatever enabling does.
    if (enable)
      try {
        await mods.act(`enable:${mod.id}`, () => api(`${one(mod.id)}/enable`, "POST"));
      } catch (failure) {
        enableFailed?.(mod.id, copy.enableFailed(failure.message));
      }
    setBusy("");
    close();
  };
  const heading = (key, label, action) => (
    <GroupLabel id={`${id}-${key}`} as="h3" action={action}>
      {label}
    </GroupLabel>
  );
  return (
    <Modal
      title={isNew ? copy.titleNew(name) : copy.titleChange(name)}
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
          ) : isNew ? (
            <>
              <button
                type="button"
                className="button secondary"
                disabled={Boolean(busy)}
                onClick={() => decide("approve")}
              >
                {copy.approveOnly}
              </button>
              <button
                type="button"
                className="button primary"
                disabled={Boolean(busy)}
                onClick={() => decide("approve", { enable: true })}
              >
                {copy.approveEnable}
              </button>
            </>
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
      {/* The mod's claim about itself, never AgentPier's: labelled and plain text. */}
      <figure className="mods-approval-claim">
        <figcaption>{copy.modSays}</figcaption>
        <blockquote>{description || copy.noDescription}</blockquote>
      </figure>
      {manifest.permissions?.includes("sessions.start") && (
        <p className="mods-approval-cost">{copy.statementCost}</p>
      )}
      {(!isNew || widening.length > 0) && (
        <section aria-labelledby={`${id}-new`}>
          {heading("new", copy.whatIsNew)}
          {widening.length ? (
            <ul className="mods-approval-list" aria-labelledby={`${id}-new`}>
              {widening.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            <p className="mods-muted">{copy.nothingNew}</p>
          )}
        </section>
      )}
      <section aria-labelledby={`${id}-may`}>
        {heading(
          "may",
          modsCopy.detail.mayDo,
          items.some((item) => item.kind === "hook") &&
            openDocs && {
              label: modsCopy.docs.aboutEvents,
              onClick: () => openDocs("hooks"),
            },
        )}
        {items.length ? (
          <ul className="mods-approval-list" aria-labelledby={`${id}-may`}>
            {items.map((item) => (
              <li key={item.key} className={item.sensitive ? "mods-sensitive" : ""}>
                <span>{item.label}</span>
                {item.sensitive && (
                  <span className="mods-sensitive-mark">{modsCopy.sensitive}</span>
                )}
                {item.isNew && <span className="mods-new">{copy.newMark}</span>}
                {item.detail ? <small>{item.detail}</small> : null}
                {item.note ? <small>{item.note}</small> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mods-muted">{modsCopy.detail.noPermissions}</p>
        )}
      </section>
      <section aria-labelledby={`${id}-tools`}>
        {heading("tools", copy.tools)}
        {tools.length ? (
          <ul className="mods-approval-list" aria-labelledby={`${id}-tools`}>
            {tools.map((tool) => (
              <li key={String(tool.name)}>
                <span>{String(tool.name)}</span>
                {newTools.has(String(tool.name)) && (
                  <span className="mods-new">{copy.newMark}</span>
                )}
                {tool.description ? <small>{String(tool.description)}</small> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mods-muted">{copy.noTools}</p>
        )}
      </section>
      <section aria-labelledby={`${id}-files`}>
        {heading("files", copy.files)}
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
      </section>
      <div className="mods-approval-statements">
        <p>{copy.statementProcess}</p>
        <p>{copy.statementLimits}</p>
        {manifest.web && <p>{copy.statementWeb}</p>}
      </div>
      <ErrorMessage error={error} />
    </Modal>
  );
}
