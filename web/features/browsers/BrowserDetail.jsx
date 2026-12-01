import React, { useId, useState } from "react";
import ConfirmDialog from "../../components/ConfirmDialog.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow from "../../components/ListRow.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import { routePath } from "../../app/routes.js";
import { browsersCopy } from "../../lib/i18n/messages/browsers.js";
import BrowserFormDialog from "./BrowserFormDialog.jsx";
import { browserStatus } from "./browser-view.js";
import { browserLiveRoute } from "./routes.js";
import useBrowserProjects, { projectName } from "./useBrowserProjects.js";

const sessionRoute = (id) => ({ view: "workspace", sessionId: id });

/**
 * One browser beside the list (/browsers/<id>): its settings with **Edit**, the
 * running sessions that may use it (**Used by**, Project managed or assigned, and
 * which one uses it now), the sessions' takeover requests, and its actions: the live
 * view, start or stop, **Reset profile** and delete, the last two confirmed. While
 * the owner holds it (`held`), `holder` is null: that never shows as free.
 */
export default function BrowserDetail({ browser, browsers, navigate, removed }) {
  const copy = browsersCopy.detail;
  const id = useId();
  const projects = useBrowserProjects(browser.projectIds);
  const [editing, setEditing] = useState(false),
    [confirm, setConfirm] = useState(null),
    [error, setError] = useState("");
  const { pending } = browsers;
  const busy = (key) => pending.has(`${key}:${browser.id}`);
  const act = async (run) => {
    setError("");
    try {
      await run();
    } catch (failure) {
      setError(failure.message);
    }
  };
  const status = browserStatus(browser);
  const live = (take = false) => browserLiveRoute(browser.id, { take });
  const go = (route) => (event) => {
    event?.preventDefault?.();
    navigate(route);
  };
  const names = browser.projectIds.map((projectId) =>
    projects.list ? projectName(projects.list, projectId) : "…",
  );
  const holderId = browser.holder?.sessionId;
  const requests = browser.takeoverRequests;
  return (
    <article className="browsers-detail" aria-labelledby={`${id}-name`}>
      <header className="browsers-detail-head">
        <h2 id={`${id}-name`}>{browser.name}</h2>
        <p className="browsers-detail-status" role="status">
          <StatusDot tone={status.tone} />
          {status.text}
        </p>
      </header>
      <ErrorMessage error={error} />
      {requests.length > 0 && (
        <section aria-labelledby={`${id}-requests`}>
          <GroupLabel
            id={`${id}-requests`}
            as="h3"
            action={{
              label: copy.dismiss,
              disabled: busy("dismiss"),
              onClick: () => act(() => browsers.dismiss(browser.id)),
            }}
          >
            {copy.requests}
          </GroupLabel>
          <ListCard labelledBy={`${id}-requests`}>
            {requests.map((request) => (
              <ListRow
                key={request.sessionId}
                label={
                  request.name ? copy.requestFrom(request.name) : copy.requestUnnamed
                }
                sub={request.reason || undefined}
                href={routePath(live(true))}
                onClick={go(live(true))}
                value={browsersCopy.takeOver}
              />
            ))}
          </ListCard>
        </section>
      )}
      <section aria-labelledby={`${id}-settings`}>
        <GroupLabel
          id={`${id}-settings`}
          as="h3"
          action={{ label: copy.edit, onClick: () => setEditing(true) }}
        >
          {copy.settings}
        </GroupLabel>
        <ListCard labelledBy={`${id}-settings`}>
          <ListRow
            label={browsersCopy.form.headless}
            value={browser.headless ? copy.on : copy.off}
          />
          <ListRow
            label={browsersCopy.form.privateNetworks}
            value={browser.allowPrivateNetwork ? copy.on : copy.off}
          />
          <ListRow
            label={copy.projects}
            sub={names.length ? names.join(", ") : copy.noProjects}
          />
        </ListCard>
      </section>
      <section aria-labelledby={`${id}-used`}>
        <GroupLabel id={`${id}-used`} as="h3">
          {copy.usedBy}
        </GroupLabel>
        {browser.sessions.length ? (
          <ListCard labelledBy={`${id}-used`}>
            {browser.sessions.map((session) => (
              <ListRow
                key={session.id}
                label={session.name}
                sub={session.via === "project" ? copy.viaProject : copy.viaSession}
                value={session.id === holderId ? copy.holds : undefined}
                href={routePath(sessionRoute(session.id))}
                onClick={go(sessionRoute(session.id))}
              />
            ))}
          </ListCard>
        ) : (
          <p className="browsers-empty">{copy.nobody}</p>
        )}
      </section>
      <section aria-labelledby={`${id}-actions`}>
        <GroupLabel id={`${id}-actions`} as="h3">
          {copy.actions}
        </GroupLabel>
        <ListCard labelledBy={`${id}-actions`}>
          <ListRow
            label={copy.liveView}
            sub={copy.liveViewSub}
            href={routePath(live())}
            onClick={go(live())}
          />
          {browser.running ? (
            <ListRow
              label={copy.stop}
              disabled={busy("stop")}
              onClick={() => act(() => browsers.stop(browser.id))}
              chevron={false}
            />
          ) : (
            <ListRow
              label={copy.start}
              sub={busy("start") ? copy.busy : undefined}
              disabled={busy("start")}
              onClick={() => act(() => browsers.start(browser.id))}
              chevron={false}
            />
          )}
          <ListRow
            label={copy.reset}
            sub={copy.resetSub}
            disabled={busy("reset")}
            onClick={() => setConfirm("reset")}
            chevron={false}
          />
          <ListRow
            label={copy.remove}
            sub={copy.removeSub}
            disabled={busy("delete")}
            onClick={() => setConfirm("delete")}
            chevron={false}
          />
        </ListCard>
      </section>
      {editing && (
        <BrowserFormDialog
          browser={browser}
          save={(fields) => browsers.update(browser.id, fields)}
          close={() => setEditing(false)}
        />
      )}
      {confirm === "reset" && (
        <ConfirmDialog
          title={copy.resetTitle(browser.name)}
          body={copy.resetBody}
          confirmLabel={copy.reset}
          destructive
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            act(() => browsers.reset(browser.id));
          }}
        />
      )}
      {confirm === "delete" && (
        <ConfirmDialog
          title={copy.removeTitle(browser.name)}
          body={copy.removeBody}
          confirmLabel={copy.removeConfirm}
          destructive
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            act(async () => {
              await browsers.remove(browser.id);
              removed();
            });
          }}
        />
      )}
    </article>
  );
}
