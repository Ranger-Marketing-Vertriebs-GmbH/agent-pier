import React, { useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import Icon from "../../components/Icon.jsx";
import { usePageAction } from "../../app/page-action.js";
import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";
import BrowserDetail from "./BrowserDetail.jsx";
import BrowserFormDialog from "./BrowserFormDialog.jsx";
import BrowserList from "./BrowserList.jsx";
import BrowsersFrame from "./BrowsersFrame.jsx";
import BrowserLivePage from "./BrowserLivePage.jsx";
import { browserCreateAction } from "./browser-search-entries.js";
import { browserRoute, browsersRoute } from "./routes.js";
import useBrowsers from "./useBrowsers.js";
import "./browsers.css";

/**
 * The Browsers area (menu › Browsers, /browsers), owner only: the browsers for coding
 * sessions beside the chosen one's detail (/browsers/<id>), or a browser's live view
 * (/browsers/<id>/live). Everything follows the live topic `browsers` (useBrowsers.js).
 */
export default function BrowsersArea({
  route,
  navigate,
  sessions,
  openNavigation,
  navigationOpen,
}) {
  const browsers = useBrowsers();
  const [creating, setCreating] = useState(false);
  // ⌘K "New browser" opens the dialog once the page has its list.
  usePageAction(browserCreateAction, () => setCreating(true), Boolean(browsers.view));
  const frame = { route, go: navigate, openNavigation, navigationOpen };
  const list = browsers.view?.browsers ?? [];
  const selected = route.browserId
    ? list.find((browser) => browser.id === route.browserId)
    : null;
  if (route.live)
    return (
      <BrowserLivePage
        // Another browser starts anew.
        key={route.browserId}
        frame={frame}
        browsers={browsers}
        browserId={route.browserId}
        take={route.take === true}
        sessions={sessions}
      />
    );
  const select = (id) => navigate(id ? browserRoute(id) : browsersRoute());
  return (
    <BrowsersFrame
      frame={{
        ...frame,
        actions: (
          <button
            type="button"
            className="button primary"
            disabled={!browsers.view}
            onClick={() => setCreating(true)}
          >
            <Icon name="plus" />
            {copy.newBrowser}
          </button>
        ),
      }}
      sessions={sessions}
    >
      <div className="browsers-page">
        <p className="browsers-intro">{copy.intro}</p>
        {browsers.loading && !browsers.view && <p role="status">{copy.loading}</p>}
        <ErrorMessage error={browsers.view ? "" : browsers.error} />
        {browsers.view && (
          <BrowserList
            browsers={browsers}
            selectedId={route.browserId || ""}
            select={select}
            detail={
              selected ? (
                <BrowserDetail
                  key={selected.id}
                  browser={selected}
                  browsers={browsers}
                  navigate={navigate}
                  removed={() => select("")}
                />
              ) : route.browserId ? (
                <p className="browsers-placeholder" role="status">
                  {copy.errors.BROWSER_NOT_FOUND}
                </p>
              ) : (
                list.length > 0 && <p className="browsers-placeholder">{copy.choose}</p>
              )
            }
          />
        )}
      </div>
      {creating && (
        <BrowserFormDialog
          save={async (fields) => {
            const created = await browsers.create(fields);
            if (created?.id) navigate(browserRoute(created.id));
          }}
          close={() => setCreating(false)}
        />
      )}
    </BrowsersFrame>
  );
}
