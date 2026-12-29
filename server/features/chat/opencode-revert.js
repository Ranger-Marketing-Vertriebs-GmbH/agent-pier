import { problem } from "../../lib/storage.js";
import { serverMessages } from "../../lib/i18n/de.js";

// An undo in OpenCode is staged first: the session names the message it goes back to
// (`revert`), and its messages stay stored until the undo is committed (the next
// prompt) or cleared (redo). The chat shows what counts now.
const invalid = () => problem(serverMessages.chat.sessionHistoryMismatch, 409);

/** The staged undo `{ messageID }` of a session, or null. */
export function openCodeRevert(value) {
  if (!value) return null;
  if (typeof value.messageID !== "string" || !value.messageID) throw invalid();
  return value;
}

/** An export without the messages from the staged undo on. */
export function activeOpenCodeExport(exported) {
  const revert = openCodeRevert(exported.info?.revert);
  if (!revert) return exported;
  const index = exported.messages.findIndex((message) => message.id === revert.messageID);
  if (index < 0) throw invalid();
  return { ...exported, messages: exported.messages.slice(0, index) };
}
