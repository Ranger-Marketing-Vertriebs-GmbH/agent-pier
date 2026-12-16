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

/** How long a launch waits for the draft before it opens the session anyway (ms). */
export const SEED_WAIT = 1500;

/**
 * Puts `text` into the chat input of `session` (a session just started), after any
 * text already there, under the key the session's chat reads (`deliveryScope` of
 * the same session record). Nothing is sent: the owner reads and sends it. A draft
 * with a message on its way, or one that cannot be read or written, is left alone;
 * the session started anyway. Waits at most `wait` ms (another tab may hold the
 * draft's lock); the write then finishes on its own.
 */
export async function seedChatDraft(
  session,
  text,
  { draftOf = localChatDraft, wait = SEED_WAIT } = {},
) {
  if (!session?.id || !text) return;
  const seed = (async () => {
    const draft = draftOf(deliveryScope(session));
    const current = draft.getSnapshot();
    if (current.outbox || draft.corrupt) return;
    await draft.change({ text: appendedDraftText(current.text, text) });
  })().catch(() => {
    /* The idea is a convenience; the started session matters more. */
  });
  let timer;
  await Promise.race([
    seed,
    new Promise((resolve) => (timer = setTimeout(resolve, wait))),
  ]);
  clearTimeout(timer);
}
