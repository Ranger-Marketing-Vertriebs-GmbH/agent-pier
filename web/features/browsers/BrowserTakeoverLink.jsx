import React from "react";
import Icon from "../../components/Icon.jsx";
import { useAppNavigate, useCrossLink } from "../../app/cross-link.js";
import { routePath } from "../../app/routes.js";
import { isPlainClick } from "../../components/link-click.js";
import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";
import { browserLiveRoute } from "./routes.js";

/**
 * The take-over link of a session browser in a session's chat
 * (`agentpier:browser-takeover/<browser id>`, the `markdown` of
 * `browser_request_takeover`): a **Take over browser** button that opens the
 * browser's live view taking control (/browsers/<id>/live?take=1), whose back arrow
 * returns to this chat. A real link, so it can be opened in another tab; a plain click
 * navigates inside the app.
 */
export default function BrowserTakeoverLink({ browserId }) {
  const navigate = useAppNavigate();
  const route = useCrossLink()(browserLiveRoute(browserId, { take: true }));
  return (
    <a
      className="button secondary compact assistant-takeover-link"
      href={routePath(route)}
      onClick={(event) => {
        if (!navigate || !isPlainClick(event)) return;
        event.preventDefault();
        navigate(route);
      }}
    >
      <Icon name="globe" size={14} />
      {copy.takeOver}
    </a>
  );
}
