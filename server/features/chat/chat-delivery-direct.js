import { promptOfDelivery } from "./delivery-prompt-id.js";

// The first is above what the launch gives the calls of one command
// (requests/opencode-events.js). The session's input stays locked meanwhile, so the second
// is short: the server's event confirms the message as well.
const FIRST_MS = 3500;
const AGAIN_MS = 1500;
const unconfirmed = () => Error("The CLI did not confirm the message.");

/**
 * Hands `prompt` (sessions/direct-prompt.js) to the open conversation's own server,
 * through the launch that owns it. False when nothing was sent, as with a launch from
 * before this command existed: the terminal takes the message then. Rejects when the
 * CLI may have it, also after a second try with the same id. With `again` an earlier
 * delivery may have sent it: false then says only that the server does not have it.
 */
export async function sendDirect({ commands, id, sessionID, receipt, prompt, again }) {
  if (!sessionID || !commands?.connected(id)) return false;
  const params = { ...prompt, sessionID, id: promptOfDelivery(receipt.deliveryId) };
  const send = async (repeated) => {
    const command = {
      name: "session.message",
      params: repeated ? { ...params, again: true } : params,
    };
    const timeoutMs = repeated && !again ? AGAIN_MS : FIRST_MS;
    const answer = await commands.send(id, command, { timeoutMs });
    if (answer.ok) return answer.data?.taken === true;
    if (answer.reason === "unknown command") return false;
    throw unconfirmed();
  };
  const before = receipt.submittedAt;
  receipt.submittedAt = Date.now();
  const outcome = async () => {
    if (again) return send(true);
    let unsent = false;
    try {
      return await send(false);
    } catch (error) {
      unsent = error.unsent === true;
    }
    try {
      if (await send(!unsent)) return true;
    } catch (error) {
      if (unsent && error.unsent) return false;
      throw unconfirmed();
    }
    // Only an answer that it has the message counts after one that may have left.
    if (unsent) return false;
    throw unconfirmed();
  };
  const taken = await outcome();
  if (taken) receipt.confirmation = "events";
  else if (before) receipt.submittedAt = before;
  else delete receipt.submittedAt;
  return taken;
}
