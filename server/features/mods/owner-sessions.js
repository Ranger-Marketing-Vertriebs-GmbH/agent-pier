import { isCodingCli } from "../clis/catalog.js";

/**
 * Whether a session is one of the owner's interactive coding sessions: the only
 * sessions that get mod tools, may call the mod authoring tools (and be granted
 * `mods:author`), and that mods may list, prompt or start. Not a shell, a pipeline
 * stage, a sign-in session, a restricted user's session, a session an agent started,
 * a session an Autopilot order holds (also one the owner started and attached to an
 * order later, for as long as the order holds it) or a session of an automatic ticket
 * sequence (its work or repair session). A session the owner started from a ticket by
 * hand is an interactive session: its record names the ticket just like a sequence
 * session's does, so only the sequence's own record tells them apart.
 *
 * `session` may be a stored record or, before it exists, what its launch knows
 * (`{ id, tool, pipeline, purpose, startedBy, autopilot }`).
 */
export function isOwnerInteractiveSession(session, services) {
  if (
    !session ||
    !isCodingCli(session.tool) ||
    session.pipeline ||
    session.purpose === "login" ||
    session.startedBy ||
    session.autopilot ||
    session.userId
  )
    return false;
  if (!session.id) return true;
  if (services?.autopilot?.sessionOrder?.(session.id)) return false;
  return !services?.ticketSequenceStore?.holdsSession?.(session.id);
}
