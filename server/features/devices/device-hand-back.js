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
 *   (assistants/browser-hand-back.js): in the chat whose run asked or was refused
 *   while that chat still takes turns, else in the agent's most recent chat;
 *   delivered once the agent is idle, and never over a message the owner queued
 *   there. It goes out like every queued message, as the owner's turn.
 * - A coding session gets the note as a prompt through the chat delivery
 *   (chat/chat-delivery.js), the way an agent's late answer reaches a session
 *   (assistants/session-talk/talk-dispatch.js): pasted and submitted, held behind an
 *   open prompt, once per takeover.
 *
 * A failure is logged by its code and never fails the hand-back.
 */
const named = (device) => JSON.stringify(String(device?.name ?? "").slice(0, 100));
const next =
  "Continue where you left off. Look at the screen again first (a new UI overview or screenshot): the owner changed what is on it, and element numbers from before no longer count.";

/** The note for a takeover of `device` that ended for `reason`. */
export function deviceHandBackNote(device, reason) {
  return reason === "owner"
    ? `The owner has handed the Android device ${named(device)} back to you. ${next}`
    : `The Android device ${named(device)} is available to you again: the owner no longer uses it. ${next}`;
}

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

/** Queues the note in agent `caller`'s chat. Returns what was queued, or null. */
export function noteAgentHandBack(assistants, caller, text) {
  if (!assistants?.store) return null;
  try {
    const conversation =
      askingChat(assistants, caller.id, caller.context?.conversationId) ??
      latestChat(assistants, caller.id);
    if (!conversation || assistants.queued?.get(conversation.id)) return null;
    return assistants.queue(conversation.id, { text });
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
