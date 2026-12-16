import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import ListDetail from "../../components/ListDetail.jsx";
import SettingsShell from "../../components/SettingsShell.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import { modsCopy as copy } from "../../lib/i18n/messages/mods.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { useModFailures } from "../../lib/mods/registry.js";
import { names } from "../../lib/providers.js";
import useMobileLayout from "../../lib/useMobileLayout.js";
import { isCodingCli } from "../../../server/features/clis/catalog.js";
import ModApprovalDialog from "./ModApprovalDialog.jsx";
import ModDetail from "./ModDetail.jsx";
import ModsDocs, { docsRoute } from "./ModsDocs.jsx";
import {
  firstShownMod,
  modGroups,
  modName,
  modState,
  shownManifest,
  statusLabel,
} from "./mods-model.js";
import "./mods-page.css";

const modsRoute = (modId) => ({ view: "mods", ...(modId ? { modId } : {}) });
const validView = (data) =>
  Boolean(data) && typeof data === "object" && Array.isArray(data.mods);
const ideas = ["reminder", "quiet", "notes"];

/** The page without mods: what a mod can be, three ideas and Write a mod. */
function ModsEmpty({ writeMod }) {
  const id = useId();
  return (
    <section className="mods-empty" aria-labelledby={id}>
      <h2 id={id}>{copy.empty.title}</h2>
      <p className="mods-muted">{copy.empty.text}</p>
      <ul className="mods-empty-ideas" aria-label={copy.empty.examplesLabel}>
        {ideas.map((key) => (
          <li key={key}>
            <button
              type="button"
              className="button secondary"
              onClick={() => writeMod?.(copy.empty.draft(copy.empty.examples[key]))}
            >
              {copy.empty.examples[key]}
            </button>
          </li>
        ))}
      </ul>
      <div>
        <button type="button" className="button primary" onClick={() => writeMod?.()}>
          {copy.writeMod}
        </button>
      </div>
    </section>
  );
}

/**
 * The Mods page (menu › Set up › Mods, /mods), owner only: the mods sessions wrote in
 * the groups Waiting for you, Active and Off, beside the chosen one's detail
 * (/mods/<id>; on a desktop without a choice the first one in the list, without a
 * history entry), and the approval dialog of a pending request. The header offers
 * Documentation (Mods › Documentation, /mods/docs, ModsDocs.jsx) and **Write a mod**,
 * the new-session dialog with writing mods on (`writeMod`, App.jsx). On a phone the
 * list is the start view and a chosen mod replaces it, with Back in the header. The
 * list follows the live topic `mods`; every action waits until the pushed list shows
 * its result.
 */
export default function ModsPage({
  route,
  navigate,
  tools,
  writeMod,
  openNavigation,
  navigationOpen,
}) {
  const topic = useLiveTopic("mods", "/mods");
  const { written, refresh } = topic;
  const view = validView(topic.data) ? topic.data : null;
  const phone = useMobileLayout();
  // The request the owner opened: `{ modId, revision }`, set only by Review request.
  const [reviewing, setReviewing] = useState(null);
  // An approved mod that could not be turned on: `{ modId, message }`.
  const [enableFailure, setEnableFailure] = useState(null);
  const locks = useRef(new Set());
  const act = useCallback(
    async (key, request) => {
      if (locks.current.has(key)) return undefined;
      locks.current.add(key);
      try {
        const answer = await request();
        await written();
        return answer;
      } finally {
        locks.current.delete(key);
      }
    },
    [written],
  );
  const mods = useMemo(() => ({ act, refresh }), [act, refresh]);
  const clis = (tools || [])
    .filter((tool) => isCodingCli(tool.id))
    .map((tool) => ({ id: tool.id, label: names[tool.id] || tool.name || tool.id }));
  const failures = useModFailures();
  const list = view?.mods ?? [];
  const chosenId = route.modId || "";
  // The mod a desktop shows without a choice: pinned once shown, so a pushed list
  // never swaps it (and an open draft or error with it); it changes when the owner
  // chooses another one or it is gone.
  const [pinned, setPinned] = useState("");
  const autoId = list.some((mod) => mod.id === pinned)
    ? pinned
    : (firstShownMod(list)?.id ?? "");
  useEffect(() => {
    if (chosenId) setPinned(chosenId);
    else if (!phone && autoId !== pinned) setPinned(autoId);
  }, [chosenId, phone, autoId, pinned]);
  const shownId = chosenId || (phone ? "" : autoId);
  const selected = list.find((mod) => mod.id === shownId) ?? null;
  const groups = modGroups(list).map((group) => ({
    ...group,
    label: copy.groups[group.id],
  }));
  const select = (id) => navigate(modsRoute(id));
  const openDocs = (topic) => {
    setReviewing(null);
    navigate(docsRoute(topic));
  };
  if (route.docs)
    return (
      <SettingsShell
        className="mods-shell"
        title={copy.docs.title}
        leading="back"
        leadingLabel={copy.docs.backToMods}
        onLeading={() => navigate(modsRoute())}
      >
        <div className="mods-page">
          <ModsDocs topic={route.docsTopic || ""} navigate={navigate} />
        </div>
      </SettingsShell>
    );
  // A phone shows a chosen mod on its own, with Back to the list in the header.
  const phoneDetail = phone && Boolean(chosenId);
  return (
    <SettingsShell
      className="mods-shell"
      title={phoneDetail && selected ? modName(selected) : copy.title}
      leading={phoneDetail ? "back" : "menu"}
      leadingLabel={phoneDetail ? copy.backToList : undefined}
      onLeading={phoneDetail ? () => select("") : openNavigation}
      navigationOpen={phoneDetail ? undefined : navigationOpen}
      actions={
        phoneDetail ? null : (
          <>
            <button type="button" className="button secondary" onClick={() => openDocs()}>
              {copy.docs.entry}
            </button>
            {/* Without mods the page body offers it. */}
            {!(view && !list.length) && (
              <button
                type="button"
                className="button primary"
                onClick={() => writeMod?.()}
              >
                {copy.writeMod}
              </button>
            )}
          </>
        )
      }
    >
      <div className="mods-page">
        {view && view.enabledGlobally === false && (
          <p className="mods-switched-off" role="status">
            {copy.switchedOff}
          </p>
        )}
        {topic.loading && !view && <p role="status">{copy.loading}</p>}
        <ErrorMessage error={view ? "" : topic.error} />
        {view && !list.length && <ModsEmpty writeMod={writeMod} />}
        {list.length > 0 && (
          <ListDetail
            className="mods-list-detail"
            listLabel={copy.title}
            groups={groups}
            selectedId={selected ? shownId : chosenId}
            onSelect={select}
            renderItem={(mod) => {
              const status = statusLabel(
                modState(mod, {
                  webFailed: failures.some((failure) => failure.modId === mod.id),
                }),
                copy,
              );
              const version = shownManifest(mod).version;
              return (
                <span className="mods-item">
                  <strong>{modName(mod)}</strong>
                  <small className={status.tone === "error" ? "mods-item-failed" : ""}>
                    <StatusDot tone={status.tone} />
                    {status.text}
                    {version ? ` · ${copy.version(String(version))}` : ""}
                  </small>
                  {mod.pending && mod.revision && (
                    <small className="mods-item-pending">{copy.status.pending}</small>
                  )}
                </span>
              );
            }}
            detail={
              selected ? (
                <ModDetail
                  key={selected.id}
                  mod={selected}
                  mods={mods}
                  clis={clis}
                  enabledGlobally={view?.enabledGlobally !== false}
                  enableError={
                    enableFailure?.modId === selected.id ? enableFailure.message : ""
                  }
                  clearEnableError={() => setEnableFailure(null)}
                  review={() => {
                    setEnableFailure(null);
                    setReviewing({
                      modId: selected.id,
                      revision: selected.pending?.revision ?? "",
                    });
                  }}
                  removed={() => select("")}
                  openDocs={openDocs}
                />
              ) : chosenId ? (
                <p className="mods-muted" role="status">
                  {copy.notFound}
                </p>
              ) : null
            }
          />
        )}
      </div>
      {reviewing && (
        // Stays open when the request goes or changes; never opens by itself.
        <ModApprovalDialog
          mod={list.find((mod) => mod.id === reviewing.modId) ?? null}
          opened={reviewing.revision}
          mods={mods}
          close={() => setReviewing(null)}
          openDocs={openDocs}
          enableFailed={(modId, message) => setEnableFailure({ modId, message })}
        />
      )}
    </SettingsShell>
  );
}
