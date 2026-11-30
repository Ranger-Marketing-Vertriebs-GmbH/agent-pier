import { sessionScope } from "../chat/chat-delivery.js";
import { deliveryUuid } from "../assistants/coding-sessions/session-steering.js";

/*
 * The prompts a coding session gets when the owner takes a browser over and hands it
 * back. In English, like the browser refusals it reads. Delivered through the chat
 * delivery (pasted and submitted), once per takeover; a session that is not running
 * hears nothing, and a failure is logged by code and never fails the takeover.
 */
const named = (name) => JSON.stringify(String(name ?? "").slice(0, 100));

export function browserNote(kind, browserName) {
  if (kind === "taken")
    return `[AgentPier] The owner took over the browser ${named(browserName)}. Browser calls are refused until it is handed back; you will be told.`;
  return `[AgentPier] The browser ${named(browserName)} is available again. Continue your browser task.`;
}

/** Sends the note of `kind` for `browser` ({ id, name }) into session `sessionId`. */
export async function sendBrowserNote(services, sessionId, kind, browser, at) {
  try {
    const session = await services.sessions.get(sessionId);
    if (session?.status !== "running") return null;
    return await services.chatDelivery.send(session.id, {
      deliveryId: deliveryUuid(`browser-note:${browser.id}:${kind}:${at}`),
      deliveryScope: sessionScope(session),
      text: browserNote(kind, browser.name),
      submit: true,
    });
  } catch (error) {
    console.error(`Browser note: a session was not told (${error?.code || "unknown"}).`);
    return null;
  }
}
