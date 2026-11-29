/*
 * A note AgentPier queues into a chat by itself (queued-messages.js queuedOrigins):
 * that an Android device (devices/device-hand-back.js) or the agent's browser
 * (browser-hand-back.js) is the agent's again. A chat holds one queued message: a
 * note joins a note of its own origin that waits there (each line once), and never a
 * message of another origin. While another message waits there (the person's own,
 * or a note of the other origin), the note is kept in memory and takes the queue's
 * place once that message has left it (sent, or taken back), so it goes out after
 * it; a restart forgets a note that waited so.
 */

// How many chats may have notes waiting behind another message at once.
const maxLater = 50;

// The notes that wait in memory behind another queued message, per agents service:
// conversation id -> origin -> { text: the notes, one per line, onError }.
const later = new WeakMap();
const lines = (text) => String(text ?? "").split("\n");
const joined = (text, note) =>
  lines(text).includes(note) ? text : [text, note].filter(Boolean).join("\n");

// Queues `text` in the chat when the queue takes it there now: the place is free,
// or a note of the same origin waits in it, which `text` joins. False while another
// message holds the place.
function queueNow(assistants, conversationId, text, origin) {
  const waiting = assistants.queued?.get(conversationId);
  if (!waiting) return assistants.queue(conversationId, { text }, origin);
  if (waiting.origin !== origin || waiting.state !== "waiting") return false;
  const missing = lines(text).filter((note) => !lines(waiting.text).includes(note));
  if (!missing.length) return waiting;
  return assistants.queue(conversationId, { text: missing.join("\n") }, origin);
}

// Keeps `text` for the chat until the message that holds its queue has left it:
// every change of that chat tries again (AssistantService#changed).
function queueLater(assistants, conversationId, text, origin, onError) {
  let waiting = later.get(assistants);
  if (!waiting) {
    waiting = new Map();
    later.set(assistants, waiting);
    assistants.events?.on?.("conversation", (id) => {
      const notes = waiting.get(id);
      if (!notes) return;
      for (const [noteOrigin, note] of [...notes]) {
        try {
          if (queueNow(assistants, id, note.text, noteOrigin) === false) continue;
        } catch (error) {
          // The chat takes no message any more (archived, deleted, too long).
          note.onError(error);
        }
        // Queued, or never to be: either way it waits no longer. Deleted after the
        // queueing, whose own change of the chat finds the note still there and its
        // lines already in the queue.
        notes.delete(noteOrigin);
      }
      if (!notes.size) waiting.delete(id);
    });
  }
  const notes = waiting.get(conversationId) ?? new Map();
  notes.set(origin, { text: joined(notes.get(origin)?.text, text), onError });
  waiting.set(conversationId, notes);
  while (waiting.size > maxLater) waiting.delete(waiting.keys().next().value);
}

/**
 * Queues the note `text` under `origin` in chat `conversationId`: now when the queue
 * takes it, else behind the message that waits there. Returns what was queued, or
 * null for a note that waits behind another message. Throws what the queue throws
 * for the chat (archived, deleted); `onError` hears what a later try throws.
 */
export function queueNote(assistants, conversationId, text, origin, onError = () => {}) {
  const queued = queueNow(assistants, conversationId, text, origin);
  if (queued !== false) return queued;
  queueLater(assistants, conversationId, text, origin, onError);
  return null;
}
