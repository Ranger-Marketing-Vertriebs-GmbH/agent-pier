import React from "react";
import Icon from "../../../components/Icon.jsx";
import { useAppNavigate, useCrossLink } from "../../../app/cross-link.js";
import { routePath } from "../../../app/routes.js";
import { isPlainClick } from "../../../components/link-click.js";
import { deviceViewRoute } from "./device-view-route.js";

/**
 * The take-over link of a device in a chat (`agentpier:device-takeover/<device id>`,
 * the `markdown` an agent's or a session's `request_takeover` answers): a button that
 * opens the device's live view with **Take over** in focus; the owner takes over
 * there with a click of their own, and its back arrow returns to this chat. A real link, so it can be opened in another tab;
 * a plain click navigates inside the app.
 */
export default function DeviceTakeoverLink({ deviceId, children }) {
  const navigate = useAppNavigate();
  // The view's back arrow returns to this chat.
  const route = useCrossLink()(deviceViewRoute(deviceId, { takeover: true }));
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
      <Icon name="phone" size={14} />
      {children}
    </a>
  );
}
