import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { nativePromptState } from "../sessions/native-prompt.js";
import { promptTextHash } from "./delivery-acceptance.js";
import { confirmable } from "./chat-delivery-recovery.js";

const squash = (text) => text.replace(/\s+/g, "");

/** The handed-off messages of session `id` the CLI has not taken, by text, in order. */
function unaccepted(delivery, id) {
  const folder = delivery.folder(id);
  return [...delivery.blockable].flatMap(([file, text]) => {
    if (path.dirname(file) !== folder || delivery.active.has(file)) return [];
    const receipt = delivery.read(file);
    return receipt && confirmable.has(receipt.status) && !receipt.dismissedAt
      ? [{ file, text, receipt }]
      : [];
  });
}

/** Whether the prompt box holds text that came back: a draft, or one filling the screen. */
function holdsReturned(tool, fresh, texts) {
  const { state } = nativePromptState(tool, fresh);
  if (state !== "unknown") return state === "draft";
  const screen = squash(fresh.raw.replace(/\x1b\[[0-9;:]*m/g, ""));
  return texts.some((text) =>
    text.split("\n").some((line) => squash(line) && screen.includes(squash(line))),
  );
}

/**
 * An interrupt made the CLI put the messages that waited behind the turn back into its
 * prompt box, unsent and run together with any draft there (Codex). Clears the box and
 * queues each message again, once and ahead of all others, under its own delivery id.
 * `waiting` are the text hashes the CLI's server never took. Nothing is touched unless
 * all of them are messages of this chat and the box was seen filled and then empty:
 * anything else stays in the box, and its message asks the owner as an unconfirmed one
 * does. A draft typed in the terminal goes, as with every chat message. Called under
 * the session lock (`tx`). Returns whether the messages were queued again.
 */
export async function takeBack(
  delivery,
  { id, tx, waiting, clear, waitMs = 3000, stepMs = 50 },
) {
  const open = unaccepted(delivery, id);
  const mine = waiting.map((hash) => {
    const index = open.findIndex((entry) => promptTextHash(entry.text) === hash);
    return index < 0 ? null : open.splice(index, 1)[0];
  });
  if (!mine.length || mine.includes(null)) return false;
  const texts = mine.map((entry) => entry.text);
  const until = async (done) => {
    for (const deadline = performance.now() + waitMs; ;) {
      const fresh = await tx.screen();
      if (done(fresh)) return true;
      if (performance.now() >= deadline) return false;
      await sleep(stepMs);
    }
  };
  const { tool } = tx.session;
  if (!(await until((fresh) => holdsReturned(tool, fresh, texts)))) return false;
  await clear();
  if (!(await until((fresh) => nativePromptState(tool, fresh).state === "empty")))
    return false;
  delivery.held.front(
    id,
    mine.map(({ file, text, receipt }) => {
      delivery.withdrawAcceptance(id, file, receipt);
      receipt.status = "pending";
      receipt.returned = true;
      receipt.journal = { phase: "reserved" };
      receipt.waiting = "queue";
      receipt.reason = "CHAT_QUEUED";
      delete receipt.submittedAt;
      delete receipt.confirmation;
      delivery.active.add(file);
      delivery.write(file, receipt);
      return { id, file, receipt, text, hash: receipt.hash, scope: receipt.scope };
    }),
  );
  return true;
}
