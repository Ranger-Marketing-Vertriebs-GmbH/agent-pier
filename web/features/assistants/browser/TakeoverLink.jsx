import React, { useMemo } from "react";
import Icon from "../../../components/Icon.jsx";
import RouteLink from "../RouteLink.jsx";
import DeviceTakeoverLink from "../../devices/view/DeviceTakeoverLink.jsx";
import { takeoverDeviceId } from "../../devices/view/device-takeover-href.js";
import { browserOffered, browserRoute, takeoverHref } from "./browser-entry.js";
import { takeoverUrl } from "./takeover-link.js";

/**
 * The `takeover` of an agent chat, on the owner's own agents, which are told to write
 * the links: `assistantId` when the agent's browser link opens its browser taking
 * control (assistant-bootstrap.js; null without a browser), and that a device's link
 * opens the device's view (agentpier_device `request_takeover`). Null elsewhere.
 */
export function useTakeoverLink(assistant, navigate) {
  const own = Boolean(assistant?.id) && !assistant.userAccess;
  const browser = own && browserOffered(assistant);
  const id = assistant?.id;
  return useMemo(
    () => (own ? { assistantId: browser ? id : null, navigate } : null),
    [own, browser, id, navigate],
  );
}

/**
 * The markdown props for an agent's message (AssistantMessage.jsx): its take-over
 * links become buttons, the browser's to its browser page taking control and a
 * device's to that device's live view (`takeover`: `{ assistantId, navigate }`);
 * without one (another chat, no browser) they are plain text.
 */
export function takeoverMarkdown(takeover) {
  return {
    urlTransform: takeoverUrl,
    components: {
      a: ({ node: _node, href, children, ...props }) => {
        const deviceId = takeoverDeviceId(href);
        if (deviceId)
          return takeover ? (
            <DeviceTakeoverLink deviceId={deviceId}>{children}</DeviceTakeoverLink>
          ) : (
            <span>{children}</span>
          );
        return href !== takeoverHref ? (
          <a {...props} href={href} target="_blank" rel="noreferrer noopener">
            {children}
          </a>
        ) : takeover?.assistantId ? (
          <RouteLink
            className="button secondary compact assistant-takeover-link"
            route={browserRoute(takeover.assistantId, { takeover: true })}
            navigate={takeover.navigate}
          >
            <Icon name="globe" size={14} />
            {children}
          </RouteLink>
        ) : (
          <span>{children}</span>
        );
      },
    },
  };
}
