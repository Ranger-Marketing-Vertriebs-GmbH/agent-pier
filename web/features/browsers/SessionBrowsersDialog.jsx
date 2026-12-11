import React, { useEffect, useId, useRef, useState } from "react";
import Modal from "../../components/Modal.jsx";
import LearnMore from "../../components/LearnMore.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow from "../../components/ListRow.jsx";
import GrantPicker, { grantDialogClass } from "../../components/GrantPicker.jsx";
import { setGrant } from "../../components/grant-picker.js";
import { useAppNavigate, useCrossLink } from "../../app/cross-link.js";
import { routePath } from "../../app/routes.js";
import { isPlainClick } from "../../components/link-click.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { browsersCopy } from "../../lib/i18n/messages/browsers.js";
import { browserGrantEntries, keptIds, sessionLiveBrowsers } from "./browser-view.js";
import { browserLiveRoute, browsersRoute } from "./routes.js";
import useBrowsers from "./useBrowsers.js";
import useSessionBrowsers from "./useSessionBrowsers.js";
import "../ssh/ssh.css";

const same = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * A running coding session's browsers (header icon, ⋯ on a phone, ⌘K "<session> ·
 * Browsers"): the browsers it may use, saved with PUT and kept while the session
 * exists. Its project's browsers show as allowed and Project managed, removable only
 * on the browser or the project, as SSH accesses. The dialog follows
 * `session.browsers:<id>` and `browsers` while open: a pushed value replaces the
 * choice only while it is unchanged, otherwise it keeps it (minus browsers that are
 * gone), as SessionDevicesDialog does. **Live view** lists the browsers the session may
 * use now (saved), each opening its live view, taking control where this session asks
 * for a takeover; the live view's back arrow returns to the session.
 */
export default function SessionBrowsersDialog({ session, close }) {
  const copy = browsersCopy.session;
  const access = useSessionBrowsers(session.id);
  const browsers = useBrowsers();
  const navigate = useAppNavigate();
  const crossLink = useCrossLink();
  const liveId = useId();
  const { data } = access;
  const list = browsers.view?.browsers ?? null;
  const [selected, setSelected] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState(false);
  const base = useRef(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!data) return;
    const stored = data.browserIds;
    const before = base.current;
    setSelected((current) =>
      current === null || (before && same(current, before)) ? stored : current,
    );
    base.current = stored;
  }, [data]);
  // A browser deleted elsewhere drops from the choice.
  useEffect(() => {
    if (!list || !selected) return;
    const kept = keptIds(selected, list);
    if (kept !== selected) setSelected(kept);
  }, [list, selected]);
  const loadError = access.error || browsers.error;
  const ready = Boolean(data && list && selected);
  const offered = ready && data.eligible;
  const change = (ids) => {
    setSaved(false);
    setSelected(ids);
  };
  const submit = async () => {
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const result = await access.save(keptIds(selected, list));
      if (mounted.current) {
        base.current = result.browserIds;
        setSelected(result.browserIds);
        setSaved(true);
      }
    } catch (failure) {
      if (mounted.current) setError(failure.message);
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  // A link that leaves for another page closes the dialog first; without the app's
  // navigate it loads the page.
  const go = (route) => () => {
    close();
    navigate(route);
  };
  const leave = (route) => (event) => {
    if (!navigate || !isPlainClick(event)) return;
    event.preventDefault();
    go(route)();
  };
  const manageRoute = browsersRoute();
  const manage = (
    <a
      className="ssh-dialog-manage"
      href={routePath(manageRoute)}
      onClick={leave(manageRoute)}
    >
      {copy.manage}
    </a>
  );
  const live = ready ? sessionLiveBrowsers(list, data, session.id) : [];
  const liveViews = live.length > 0 && (
    <section>
      <GroupLabel id={liveId} as="h3">
        {copy.liveGroup}
      </GroupLabel>
      <ListCard labelledBy={liveId}>
        {live.map((browser) => {
          const route = crossLink(browserLiveRoute(browser.id, { take: browser.asked }));
          return (
            <ListRow
              key={browser.id}
              label={browser.name}
              sub={browser.status.text}
              value={browser.asked ? browsersCopy.takeOver : browsersCopy.detail.liveView}
              href={routePath(route)}
              onClick={navigate ? go(route) : undefined}
              disabled={busy}
            />
          );
        })}
      </ListCard>
    </section>
  );
  return (
    <Modal
      title={copy.title}
      close={() => {
        if (!busy) close();
      }}
      closeDisabled={busy}
      className={`session-browsers-dialog ${grantDialogClass}`}
      footer={
        offered ? (
          <>
            {error ? (
              <p className="dialog-actions-note error" role="alert">
                {error}
              </p>
            ) : (
              (busy || saved) && (
                <p className="dialog-actions-note" role="status">
                  {busy ? copy.busy : copy.saved}
                </p>
              )
            )}
            <button className="button primary" disabled={busy} onClick={submit}>
              {commonCopy.save}
            </button>
          </>
        ) : null
      }
    >
      <LearnMore hint={copy.summary}>
        <p>{copy.hint}</p>
        <p>{copy.scope}</p>
      </LearnMore>
      {!ready && !loadError && <p role="status">{copy.loading}</p>}
      {!ready && loadError && (
        <div className="dialog-status-action">
          <p className="dialog-status dialog-status-error" role="alert">
            {loadError}
          </p>
          <button
            className="button secondary"
            onClick={() => {
              access.refresh();
              browsers.refresh();
            }}
          >
            {commonCopy.retry}
          </button>
        </div>
      )}
      {ready && !data.eligible && (
        <p className="dialog-status dialog-status-warning" role="status">
          {copy.ineligible}
        </p>
      )}
      {offered && (
        <>
          <p
            className={`dialog-status dialog-status-${data.tools === "ready" ? "ok" : "warning"}`}
            role="status"
          >
            {copy.tools[data.tools === "ready" ? "ready" : "missing"]}
          </p>
          <GrantPicker
            entries={browserGrantEntries(list, {
              selected,
              inherited: data.inherited,
              onRemoveExplicit: (id) => change(setGrant(selected, id, false)),
            })}
            selected={selected}
            onChange={change}
            typeLabel={copy.typeLabel}
            listLabel={copy.title}
            disabled={busy}
            emptyText={copy.empty}
            autoFocus
          >
            {liveViews}
            {manage}
          </GrantPicker>
        </>
      )}
    </Modal>
  );
}
