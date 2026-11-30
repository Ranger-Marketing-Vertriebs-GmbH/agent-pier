// The link a coding session writes into its chat to ask the owner to take one of its
// browsers over (the `markdown` of `browser_request_takeover`, server
// features/browsers/browser-actions.js):
// `[Take over the browser](agentpier:browser-takeover/<browser id>)`. The session chat
// lets it through its URL check and shows it as a button (BrowserTakeoverLink.jsx).
// An agent's own browser link has no id (`agentpier:browser-takeover`,
// assistants/browser/browser-entry.js) and is not this one.
const takeoverLink = /^agentpier:browser-takeover\/(b-[0-9a-f]{12})$/;

/** The browser id of a session's take-over link, or null for every other URL. */
export const takeoverBrowserId = (url) =>
  typeof url === "string" ? (takeoverLink.exec(url)?.[1] ?? null) : null;
