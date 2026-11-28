// The link an agent or a session writes into its chat to ask the owner to take a
// device over (the `markdown` of `request_takeover`, server
// features/devices/device-screen-actions.js):
// `[Take over the device](agentpier:device-takeover/<device id>)`. The chats let it
// through their URL check and show it as a button (DeviceTakeoverLink.jsx).
const takeoverLink = /^agentpier:device-takeover\/(d-[a-f0-9]{12})$/;

/** The device id of a take-over link, or null for every other URL. */
export const takeoverDeviceId = (url) =>
  typeof url === "string" ? (takeoverLink.exec(url)?.[1] ?? null) : null;
