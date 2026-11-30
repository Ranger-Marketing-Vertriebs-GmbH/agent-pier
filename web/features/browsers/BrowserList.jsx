import React, { useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListDetail from "../../components/ListDetail.jsx";
import ListRow from "../../components/ListRow.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import { serverText } from "../../lib/server-messages.js";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";
import { browserStatus, hostProblem, installOffered } from "./browser-view.js";

/**
 * **Install browser** while the host has no browser app (BROWSER_NO_APP): the tools'
 * install job of the managed Chrome for Testing (POST /api/tools/chromium/install,
 * Ruling 6), as the agents' BrowserInstall.jsx starts it. While it runs the row
 * follows the job's live topic `job.tool:chromium` for its progress; the browser list
 * (`host.installing`, then `host.available`) shows the end.
 */
function InstallRow({ browsers }) {
  const [error, setError] = useState("");
  const installing = browsers.view.host.installing === true;
  const progress = useLiveTopic(installing ? "job.tool:chromium" : null);
  const job = progress.data?.installations?.find((item) => item.tool === "chromium");
  const busy = installing || browsers.pending.has("install");
  return (
    <>
      <ListRow
        label={copy.host.install}
        sub={
          installing
            ? job?.message
              ? serverText(job.message)
              : copy.host.installing
            : copy.host.installSub
        }
        disabled={busy}
        onClick={
          busy
            ? undefined
            : async () => {
                setError("");
                try {
                  await browsers.install();
                } catch (failure) {
                  setError(failure.message);
                }
              }
        }
      />
      <ErrorMessage error={error} />
    </>
  );
}

/**
 * The browser list beside the chosen browser's detail (ListDetail): each browser with
 * its state (taken over by the owner, in use by a session, running or stopped) and its
 * takeover requests; above it the host's problem by its code, with **Install
 * browser** when no browser app is there.
 */
export default function BrowserList({ browsers, selectedId, select, detail }) {
  const { browsers: items, host } = browsers.view;
  const problem = hostProblem(host);
  return (
    <>
      {(problem || installOffered(host)) && (
        <ListCard label={copy.host.install}>
          {problem && !host.installing && (
            <p className="browsers-host-problem" role="status">
              {problem}
            </p>
          )}
          {installOffered(host) && <InstallRow browsers={browsers} />}
        </ListCard>
      )}
      {!items.length && <p className="browsers-empty">{copy.empty}</p>}
      {items.length > 0 && (
        <ListDetail
          className="browsers-list-detail"
          listLabel={copy.area}
          count={items.length}
          items={items}
          selectedId={selectedId}
          onSelect={select}
          mobileBackLabel={copy.backToList}
          renderItem={(browser) => {
            const status = browserStatus(browser);
            const asked = browser.takeoverRequests.length;
            return (
              <span className="browsers-item">
                <strong>{browser.name}</strong>
                <small>
                  <StatusDot tone={status.tone} />
                  {status.text}
                </small>
                {asked > 0 && (
                  <small className="browsers-item-asked">
                    {copy.status.requests(asked)}
                  </small>
                )}
              </span>
            );
          }}
          detail={detail}
        />
      )}
    </>
  );
}
