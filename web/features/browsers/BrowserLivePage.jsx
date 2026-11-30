import React, { useCallback } from "react";
import AgentBrowserView from "../assistants/browser/AgentBrowserView.jsx";
import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";
import BrowsersFrame from "./BrowsersFrame.jsx";
import { browserLiveRoute, browserRoute } from "./routes.js";

// The live view's words for a session browser, in place of an agent's (the view is
// AgentBrowserView.jsx, the stream /api/browsers/<id>/stream speaks its protocol).
const texts = () => ({
  liveTakeOver: copy.takeOver,
  liveHandBack: copy.handBack,
  liveTakeOverHint: copy.live.takeOverHint,
  liveControlMine: copy.live.controlMine,
  liveControlWarning: copy.live.controlWarning,
  liveStopBody: copy.live.stopBody,
  liveKeyboard: copy.live.keyboard,
  livePreview: copy.live.picture,
  liveReason: copy.live.reasons,
  liveErrors: { NAVIGATION_BLOCKED: copy.live.navigationBlocked },
  liveHolder: (holder) =>
    holder?.name ? copy.live.holder(holder.name) : copy.live.holderUnnamed,
});

/**
 * A session browser's live view (/browsers/<id>/live): the picture, its toolbar and
 * **Take over browser** / **Hand back**, and which session uses the browser now. While
 * the owner holds it, the sessions' calls are refused and the session is told. `take`
 * (?take=1, a session's take-over link) takes over as soon as the picture is live,
 * starting a stopped browser first; once the owner controls it the address drops it,
 * so a reload only watches. Its back arrow returns to the browser, or to the chat the
 * link came from.
 */
export default function BrowserLivePage({ frame, browsers, browserId, take, sessions }) {
  const browser = browsers.view?.browsers.find((item) => item.id === browserId);
  const navigate = frame.go;
  const returnTo = frame.route.returnTo;
  const onControl = useCallback(
    (mine) => {
      // The address keeps the chat it came from (`returnTo`).
      if (take && mine)
        navigate(
          { ...browserLiveRoute(browserId), ...(returnTo ? { returnTo } : {}) },
          true,
          true,
        );
    },
    [take, navigate, browserId, returnTo],
  );
  const name = browser?.name ?? "";
  return (
    <BrowsersFrame
      frame={frame}
      title={name || copy.singular}
      subtitle={copy.live.subtitle}
      sessions={sessions}
      back={{
        label: name || copy.backToList,
        back: () => navigate(browserRoute(browserId)),
      }}
    >
      {browsers.view && !browser ? (
        <p role="status">{copy.errors.BROWSER_NOT_FOUND}</p>
      ) : (
        <div className="browsers-live">
          <AgentBrowserView
            assistant={{ id: browserId, name }}
            title={name}
            streamPath={`/api/browsers/${encodeURIComponent(browserId)}/stream`}
            takeover={take}
            onControl={onControl}
            privacyNote={copy.live.privacy}
            texts={texts()}
          />
        </div>
      )}
    </BrowsersFrame>
  );
}
