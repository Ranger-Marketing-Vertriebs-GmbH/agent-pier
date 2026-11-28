import { defaultUrlTransform } from "react-markdown";
import { takeoverDeviceId } from "../../devices/view/device-takeover-href.js";
import { takeoverHref } from "./browser-entry.js";

/**
 * The chat's URL check for an agent's message: the agent's take-over links
 * (`agentpier:browser-takeover`, see browser-entry.js, and
 * `agentpier:device-takeover/<device id>`, see device-takeover-href.js) pass as they
 * are, every other URL as react-markdown allows it (no javascript: and the like).
 */
export const takeoverUrl = (url) =>
  url === takeoverHref || takeoverDeviceId(url) ? url : defaultUrlTransform(url);
