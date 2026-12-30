import { createHash } from "node:crypto";

// Above what the launch gives the calls of one command (requests/opencode-events.js).
const TIMEOUT_MS = 6000;

/** One id per message: OpenCode takes a prompt with a known id only once. */
const promptId = (receipt) =>
  `msg_${createHash("sha256").update(`chat:${receipt.deliveryId}`).digest("hex").slice(0, 26)}`;

/**
 * Hands `prompt` (sessions/direct-prompt.js) to the open conversation's own server,
 * through the launch that owns it. False when nothing was sent, as with a launch from
 * before this command existed: the terminal takes the message then. Rejects when the
 * CLI may have it, also after a second try with the same id.
 */
export async function sendDirect({ commands, id, sessionID, receipt, prompt }) {
  if (!sessionID || !commands?.connected(id)) return false;
  receipt.submittedAt = Date.now();
  const command = {
    name: "session.message",
    params: { ...prompt, sessionID, id: promptId(receipt) },
  };
  const send = async () => {
    const answer = await commands.send(id, command, { timeoutMs: TIMEOUT_MS });
    if (answer.ok) return answer.data?.taken === true;
    if (answer.reason === "unknown command") return false;
    throw Error("The CLI did not confirm the message.");
  };
  let taken;
  try {
    taken = await send();
  } catch {
    // Only an answer that it has the message counts now.
    if (!(await send())) throw Error("The CLI did not confirm the message.");
    taken = true;
  }
  if (taken) receipt.confirmation = "events";
  else delete receipt.submittedAt;
  return taken;
}
