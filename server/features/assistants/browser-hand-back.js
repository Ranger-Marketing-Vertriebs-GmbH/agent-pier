import { isUserAgent } from "../users/user-access.js";
import { agentPerson } from "./reminder-audience.js";
import { mainConversation } from "./routine-targets.js";
import { queueNote } from "./queued-notes.js";

/**
 * Tells the agent its browser is back (browser-takeover.js): a queued message in the
 * chat whose turn drove the browser (or else the driver's main chat, or the agent's
 * most recent chat), delivered once the agent is idle, so a run that
 * stopped while the person held the browser continues. Sent only when the agent was
 * refused during the lease (never to wake an old chat). While another message waits
 * in that chat's queue, the note waits behind it and goes out after it
 * (queued-notes.js). In English, like the tool guard's refusals the agent read.
 *
 * The person wrote nothing, also when her lease merely ran out: the note is queued
 * and recorded with an origin of its own (`browser-hand-back`, queued-messages.js
 * queuedOrigins). In the owner's own chat its turn goes on with the agent's work
 * there like any turn of that chat that is not someone else's content
 * (owner-runs.js ownerTurn: the browser, previews, files, projects, goals) and uses
 * the agent's Android devices (agent-device-origin.js), and it gets nothing that
 * needs the owner's own message: no SSH, SFTP or mail, no reminder or routine, no
 * team or writing member task, no device created, reset or deleted. In a restricted
 * user's chat (her own agent, or a shared agent her turn drove) the turn keeps her
 * id (`{ kind: "browser-hand-back", userId }`, queued-dispatch.js turnContext):
 * while she still uses the agent (owner-runs.js userNoteTurn) it goes on as her own
 * turn would, with the browser, her project folders (workspace-calls.js) and the
 * workspace files outside memory (memory-write-policy.js turnWrite), and gets
 * nothing that needs her own message: no memory written, no reminder or routine
 * listed or changed; what is closed to her own turns stays closed (owner-runs.js
 * restrictedUserTurn). Both wait for the write guard like a person's own turn
 * (write-guard-wait.js). What the person adds to the waiting note makes it her own
 * message.
 */
export const handBackNotes = {
  owner:
    "The owner has handed the browser back to you. Continue the browser task where you left off.",
  timeout:
    "The browser is back with you: the owner has not used it for a while. Continue the browser task where you left off.",
  // A user agent's driver is its user: the owner neither drives nor reads her chat.
  user: "Your user has handed the browser back to you. Continue the browser task where you left off.",
  userTimeout:
    "The browser is back with you: your user has not used it for a while. Continue the browser task where you left off.",
};

// The origin the note is queued and recorded with.
export const browserHandBackOrigin = "browser-hand-back";

/** The note for `reason` ("owner" or "timeout") to the person who held the browser. */
export function handBackNote(reason, person) {
  if (person)
    return reason === "timeout" ? handBackNotes.userTimeout : handBackNotes.user;
  return reason === "timeout" ? handBackNotes.timeout : handBackNotes.owner;
}

// A user agent's note goes to the main chat of the person who drove the browser.
function driverChat(assistants, id) {
  let agent = null;
  try {
    agent = assistants.store.getAssistant(id);
  } catch {
    /* An agent that went away: the latest chat decides, as before. */
  }
  if (!isUserAgent(agent)) return undefined;
  const person = assistants.liveView?.driver(id) ?? agentPerson(agent);
  return mainConversation(assistants.store, id, person);
}

// The chat whose turn drove the browser, while it still takes turns and belongs to
// the person who drives now.
function drivingChat(assistants, id) {
  const conversationId = assistants.liveView?.driverConversation?.(id);
  if (!conversationId) return null;
  try {
    const conversation = assistants.store.getConversation(conversationId);
    const person = typeof conversation.userId === "string" ? conversation.userId : null;
    if (
      conversation.assistantId !== id ||
      conversation.archivedAt ||
      person !== (assistants.liveView.driver(id) ?? null)
    )
      return null;
    return conversation;
  } catch {
    return null;
  }
}

/** Queues the note for agent `id`: what was queued, or null (also behind another message). */
export function noteBrowserHandBack(assistants, id, reason) {
  let conversation = drivingChat(assistants, id) ?? driverChat(assistants, id);
  if (conversation === undefined) conversation = latestChat(assistants, id);
  if (!conversation) return null;
  try {
    const person = typeof conversation.userId === "string" ? conversation.userId : null;
    return queueNote(
      assistants,
      conversation.id,
      handBackNote(reason, person),
      browserHandBackOrigin,
    );
  } catch {
    return null;
  }
}

function latestChat(assistants, id) {
  let conversation = null;
  for (const row of assistants.ledger.latestByConversation()) {
    try {
      const candidate = assistants.store.getConversation(row.conversationId);
      if (candidate.assistantId === id && !candidate.archivedAt) conversation = candidate;
    } catch {
      /* A conversation that went away meanwhile. */
    }
  }
  return conversation;
}
