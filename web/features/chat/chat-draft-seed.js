import { ChatDraft, deliveryScope } from "./chat-draft.js";
import { appendedDraftText } from "./chat-draft-reuse.js";
import { chatDeliveryCopy as copy } from "../../lib/i18n/messages/chat.js";

const storage = () => ({
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: (key) => window.localStorage.removeItem(key),
  key: (index) => window.localStorage.key(index),
  get length() {
    return window.localStorage.length;
  },
});
const lock = (name, operation) =>
  navigator.locks
    ? navigator.locks.request(name, operation)
    : Promise.reject(new Error(copy.lockUnavailable));

/** The stored chat draft of a delivery scope, shared by every tab through localStorage. */
export const localChatDraft = (scope) => new ChatDraft(storage(), scope, lock);

/**
 * Puts `text` into the chat input of `session` (a session just started), after any
 * text already there. Nothing is sent: the owner reads and sends it. A draft that
 * cannot be written is left alone; the session started anyway.
 */
export async function seedChatDraft(session, text) {
  if (!session?.id || !text) return;
  try {
    const draft = localChatDraft(deliveryScope(session));
    const current = draft.getSnapshot();
    if (current.outbox || draft.corrupt) return;
    await draft.change({ text: appendedDraftText(current.text, text) });
  } catch {
    /* The idea is a convenience; the started session matters more. */
  }
}
