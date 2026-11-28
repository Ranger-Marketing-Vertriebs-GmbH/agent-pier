import { sessionScope } from "../chat/chat-delivery.js";
import { deliveryUuid } from "../assistants/coding-sessions/session-steering.js";

/*
 * Tells the agents and coding sessions that waited for a device that it is theirs
 * again (device-takeover.js): everyone who asked the owner to take it over
 * (`request_takeover`) or was refused with DEVICE_HELD while the owner held it.
 * Nobody else hears anything, so an old chat is never woken. In English, like the
 * refusals they read.
 *
 * - An agent gets a queued message, as after a browser takeover
 *   (assistants/browser-hand-back.js), when a turn of the owner's chat with it
 *   waited (`context.run`, assistants/agent-devices.js waitingRuns): in the chat
 *   whose turn asked or was refused while that chat still takes turns, else in
 *   the agent's most recent chat. A routine's or a hook's run, a run without a
 *   turn and a member's turn on a task get none: the note would start a turn of
 *   the chat with that chat's rights, which such a run did not have. The message is
 *   delivered once the agent is idle. A chat holds one queued message: a further
 *   device's note joins the device note that waits there (one message that names
 *   every device, each once), and never a message of another origin. While the
 *   owner's own message waits there, the note is kept in memory and takes the
 *   queue's place when that message has left it (sent, or taken back), so it goes
 *   out after it; a restart forgets a note that waited so. It is queued and
 *   recorded with an origin of its own
 *   (`device-hand-back`, assistants/queued-messages.js): its turn uses the agent's
 *   devices and never creates, resets or deletes one, because the owner wrote no
 *   message (assistants/agent-device-origin.js). What the owner adds to the waiting
 *   note makes it their own message.
 * - A coding session gets the note as a prompt through the chat delivery
 *   (chat/chat-delivery.js), the way an agent's late answer reaches a session
 *   (assistants/session-talk/talk-dispatch.js): pasted and submitted, held behind an
 *   open prompt, once per takeover.
 *
 * A failure is logged by its code and never fails the hand-back; a note that could
 * not be sent is not sent again.
 */
const named = (device) => JSON.stringify(String(device?.name ?? "").slice(0, 100));
const next =
  "Continue where you left off. Look at the screen again first (a new UI overview or screenshot): the owner changed what is on it, and element numbers from before no longer count.";
// After a reset there is nothing to continue on the device itself.
const nextAfterReset =
  "It is stopped and available to you again. Start it and set up again what you need on it, then take a new UI overview or screenshot: element numbers from before no longer count.";

// The sentence around the device's name and what follows it, by why the takeover
// ended.
const sentences = {
  owner: ["The owner has handed the Android device ", " back to you.", next],
  other: [
    "The Android device ",
    " is available to you again: the owner no longer uses it.",
    next,
  ],
  reset: [
    "The owner has reset the Android device ",
    " while you waited for it: its apps, data and settings are gone.",
    nextAfterReset,
  ],
};

/**
 * The note for a takeover of `device` that ended for `reason`: "owner" (handed
 * back), "reset" (a reset ended it, told once the reset is over) or anything else
 * (the lease ran out, the holder left, the device stopped).
 */
export function deviceHandBackNote(device, reason) {
  const [before, after, then] = Object.hasOwn(sentences, reason)
    ? sentences[reason]
    : sentences.other;
  return `${before}${named(device)}${after} ${then}`;
}

// A note at the start of a text, whatever device it names.
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const anyName = String.raw`"(?:[^"\\]|\\.)*"`;
// Several notes that waited together are joined line by line (noteAgentHandBack).
const noteStart = new RegExp(
  `^(?:(?:${Object.values(sentences)
    .map(
      ([before, after, then]) =>
        `${literal(before)}${anyName}${literal(after)} ${literal(then)}`,
    )
    .join("|")})\\n?)+`,
);

/**
 * `text` without a note at its start: what the owner added to a waiting note is
 * their writing, the note is not (assistants/chat-titles.js).
 */
export const withoutHandBackNote = (text) => String(text ?? "").replace(noteStart, "");

/** The same for a coding session, marked as AgentPier's, not the user's, words. */
export const sessionHandBackNote = (device, reason) =>
  `[AgentPier] ${deviceHandBackNote(device, reason)}`;

const failed = (what) => (error) =>
  console.error(
    `Android devices: the hand-back note for ${what} failed (${error?.code || error?.status || "unknown"}).`,
  );

// The chat of the run that asked or was refused, while it is the agent's and open.
function askingChat(assistants, agentId, conversationId) {
  if (typeof conversationId !== "string") return null;
  try {
    const conversation = assistants.store.getConversation(conversationId);
    if (
      conversation.assistantId !== agentId ||
      conversation.archivedAt ||
      typeof conversation.userId === "string"
    )
      return null;
    return conversation;
  } catch {
    return null;
  }
}

function latestChat(assistants, agentId) {
  let conversation = null;
  for (const row of assistants.ledger.latestByConversation()) {
    try {
      const candidate = assistants.store.getConversation(row.conversationId);
      if (
        candidate.assistantId === agentId &&
        !candidate.archivedAt &&
        typeof candidate.userId !== "string"
      )
        conversation = candidate;
    } catch {
      // A conversation that went away meanwhile.
    }
  }
  return conversation;
}

// The kinds of run whose chat hears of a hand-back (agent-devices.js waitingRuns).
const notedRuns = new Set(["owner-turn", "turn"]);
const origin = "device-hand-back";
// How many chats may have a note waiting behind another message at once.
const maxLater = 50;

// The notes that wait in memory behind another queued message, per agents service:
// conversation id -> the notes, one per line.
const later = new WeakMap();
const lines = (text) => String(text ?? "").split("\n");
const joined = (text, note) =>
  lines(text).includes(note) ? text : [text, note].filter(Boolean).join("\n");

// Queues `text` in the chat when the queue takes it there now: the place is free,
// or a device note waits in it, which `text` joins. False while another message
// holds the place.
function queueNote(assistants, conversationId, text) {
  const waiting = assistants.queued?.get(conversationId);
  if (!waiting) return assistants.queue(conversationId, { text }, origin);
  if (waiting.origin !== origin || waiting.state !== "waiting") return false;
  const missing = lines(text).filter((note) => !lines(waiting.text).includes(note));
  if (!missing.length) return waiting;
  return assistants.queue(conversationId, { text: missing.join("\n") }, origin);
}

// Keeps `text` for the chat until the message that holds its queue has left it:
// every change of that chat tries again (AssistantService#changed).
function queueLater(assistants, conversationId, text) {
  let waiting = later.get(assistants);
  if (!waiting) {
    waiting = new Map();
    later.set(assistants, waiting);
    assistants.events?.on?.("conversation", (id) => {
      const note = waiting.get(id);
      if (note === undefined) return;
      try {
        if (queueNote(assistants, id, note) === false) return;
      } catch (error) {
        // The chat takes no message any more (archived, deleted, too long).
        failed("an agent")(error);
      }
      // Queued, or never to be: either way it waits no longer. Deleted after the
      // queueing, whose own change of the chat finds the note still there and its
      // lines already in the queue.
      waiting.delete(id);
    });
  }
  waiting.set(conversationId, joined(waiting.get(conversationId), text));
  while (waiting.size > maxLater) waiting.delete(waiting.keys().next().value);
}

/**
 * Queues the note in agent `caller`'s chat. Returns what was queued, or null: also
 * for a caller no chat turn of which waited, and for a note that waits behind
 * another message of that chat.
 */
export function noteAgentHandBack(assistants, caller, text) {
  if (!assistants?.store || !notedRuns.has(caller.context?.run)) return null;
  try {
    const conversation =
      askingChat(assistants, caller.id, caller.context?.conversationId) ??
      latestChat(assistants, caller.id);
    if (!conversation) return null;
    const queued = queueNote(assistants, conversation.id, text);
    if (queued !== false) return queued;
    queueLater(assistants, conversation.id, text);
    return null;
  } catch (error) {
    failed("an agent")(error);
    return null;
  }
}

/** Sends the note into session `caller` as a prompt. Resolves the receipt, or null. */
export async function noteSessionHandBack(services, caller, device, text, at) {
  try {
    const session = await services.sessions.get(caller.id);
    return await services.chatDelivery.send(session.id, {
      deliveryId: deliveryUuid(`device-hand-back:${device.id}:${session.id}:${at}`),
      deliveryScope: sessionScope(session),
      text,
      submit: true,
    });
  } catch (error) {
    failed("a session")(error);
    return null;
  }
}

/**
 * DeviceLiveView's `onHandBack` on `services`: `{ device: { id, name }, reason,
 * callers: [{ kind, id, name, context? }] }`. Returns the promise of every note.
 */
export function announceDeviceHandBack(services, { device, reason, callers }) {
  const at = Date.now();
  // Only who may still use the device hears that it is theirs again.
  const allowed = (caller) => {
    try {
      return services.devices.permission(caller, device.id).use;
    } catch {
      return false;
    }
  };
  return Promise.all(
    callers.filter(allowed).map(async (caller) => {
      if (caller.kind === "agent")
        return noteAgentHandBack(
          services.assistants,
          caller,
          deviceHandBackNote(device, reason),
        );
      if (caller.kind === "session")
        return noteSessionHandBack(
          services,
          caller,
          device,
          sessionHandBackNote(device, reason),
          at,
        );
      return null;
    }),
  );
}
