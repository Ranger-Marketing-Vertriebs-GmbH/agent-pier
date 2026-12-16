import React, { useCallback, useMemo, useRef, useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListDetail from "../../components/ListDetail.jsx";
import ListRow from "../../components/ListRow.jsx";
import SettingsShell from "../../components/SettingsShell.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import { modsCopy as copy } from "../../lib/i18n/messages/mods.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { useModFailures } from "../../lib/mods/registry.js";
import { names } from "../../lib/providers.js";
import { isCodingCli } from "../../../server/features/clis/catalog.js";
import ModApprovalDialog from "./ModApprovalDialog.jsx";
import ModDetail from "./ModDetail.jsx";
import ModsDocs, { docsRoute } from "./ModsDocs.jsx";
import { modName, modState, shownManifest, statusLabel } from "./mods-model.js";
import "./mods-page.css";

const modsRoute = (modId) => ({ view: "mods", ...(modId ? { modId } : {}) });
const validView = (data) =>
  Boolean(data) && typeof data === "object" && Array.isArray(data.mods);

/**
 * The Mods page (menu › Set up › Mods, /mods), owner only: the mods sessions wrote,
 * each with its version and state, beside the chosen one's detail (/mods/<id>), and
 * the approval dialog of a pending request. The list follows the live topic `mods`;
 * every action waits until the pushed list shows its result. Its Documentation entry
 * opens Mods › Documentation (/mods/docs, ModsDocs.jsx) in the same shell.
 */
export default function ModsPage({
  route,
  navigate,
  tools,
  openNavigation,
  navigationOpen,
}) {
  const topic = useLiveTopic("mods", "/mods");
  const { written, refresh } = topic;
  const view = validView(topic.data) ? topic.data : null;
  // The request the owner opened: `{ modId, revision }`, set only by Review request.
  const [reviewing, setReviewing] = useState(null);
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
  const selectedId = route.modId || "";
  const selected = list.find((mod) => mod.id === selectedId) ?? null;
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
  return (
    <SettingsShell
      className="mods-shell"
      title={copy.title}
      leading="menu"
      onLeading={openNavigation}
      navigationOpen={navigationOpen}
    >
      <div className="mods-page">
        <p className="mods-muted">{copy.intro}</p>
        <ListCard label={copy.docs.entry}>
          <ListRow
            label={copy.docs.entry}
            sub={copy.docs.entrySub}
            onClick={() => openDocs()}
          />
        </ListCard>
        {view && view.enabledGlobally === false && (
          <p className="mods-switched-off" role="status">
            {copy.switchedOff}
          </p>
        )}
        {topic.loading && !view && <p role="status">{copy.loading}</p>}
        <ErrorMessage error={view ? "" : topic.error} />
        {view && !list.length && <p className="mods-muted">{copy.empty}</p>}
        {list.length > 0 && (
          <ListDetail
            className="mods-list-detail"
            listLabel={copy.title}
            count={list.length}
            items={list}
            selectedId={selectedId}
            onSelect={select}
            mobileBackLabel={copy.backToList}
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
                  <small>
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
                  review={() =>
                    setReviewing({
                      modId: selected.id,
                      revision: selected.pending?.revision ?? "",
                    })
                  }
                  removed={() => select("")}
                  openDocs={openDocs}
                />
              ) : selectedId ? (
                <p className="mods-muted" role="status">
                  {copy.notFound}
                </p>
              ) : (
                <p className="mods-muted">{copy.choose}</p>
              )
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
        />
      )}
    </SettingsShell>
  );
}
