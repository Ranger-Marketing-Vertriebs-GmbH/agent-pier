// Stopping the answer of a real CLI session through AgentPier's own services
// (answer-stop-*.test.js): what the browser does, without the browser.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sessionScope } from "../../server/features/chat/chat-delivery.js";
import { until } from "./claude-real.js";

export function chatOf({ app, session, screen, shown }) {
  const { id } = session;
  // An open chat reads again only when the live channel says so; so do turn() and idle().
  let latest = null;
  let stale = true;
  app.chatEvents.subscribe(id, () => (stale = true));
  const live = async () => {
    if (stale) {
      stale = false;
      latest = await app.chat.read(id);
    }
    return latest;
  };
  const scope = async () => sessionScope(await app.sessions.get(id));
  const read = async () => {
    app.chat.invalidate(id);
    return app.chat.read(id);
  };
  const state = async () =>
    `${await shown()}\n${JSON.stringify(await read().catch((error) => error.message))}`;
  const chat = {
    read,
    /** Sends a chat message; resolves its delivery id. */
    async send(text) {
      const deliveryId = randomUUID();
      const deliveryScope = await scope();
      const body = { deliveryId, deliveryScope, text, submit: true };
      await app.chatDelivery.send(id, body);
      return deliveryId;
    },
    receipt: async (deliveryId) => app.chatDelivery.status(id, deliveryId, await scope()),
    /** The running answer's turn, once the chat offers to stop it. */
    turn: () =>
      until(
        async () => (await live()).answer?.turn,
        async () => `an answer to stop; ${await state()}`,
      ),
    stop: (turn) => app.answerControl.stop(id, turn),
    shows: (text) => until(async () => (await screen()).includes(text), shown),
    type: (text) =>
      app.sessions.tmux([
        "send-keys",
        "-l",
        "-t",
        `${app.sessions.target(id)}:0.0`,
        text,
      ]),
    idle: () => until(async () => !(await live()).answer, state),
    /** The chat's rows once `accept(rows)`, as short strings. */
    async rows(accept) {
      let rows;
      await until(
        async () => {
          rows = (await read()).messages.map((row) =>
            row.notice === "stopped"
              ? `stopped by ${row.by ?? "?"}`
              : `${row.role}: ${row.text.trim()}`,
          );
          return accept(rows);
        },
        async () => `the rows; ${JSON.stringify(rows)}\n${await shown()}`,
      );
      return rows;
    },
    /** Waits until each delivery was taken by the CLI, and no longer is open. */
    async accepted(...deliveries) {
      for (const deliveryId of deliveries) {
        let receipt;
        await until(
          async () => {
            receipt = await chat.receipt(deliveryId);
            return receipt.status === "accepted";
          },
          async () => `a receipt: ${JSON.stringify(receipt)}\n${await state()}`,
        );
      }
    },
  };
  return chat;
}

/** How often each text was sent to the model as a user message of its own. */
export function timesAsked(conversation, texts) {
  return texts.map(
    (text) => conversation.filter((message) => message.trim() === text).length,
  );
}

/** The last conversation the model got holds every one of `texts` once, unmerged. */
export const assertAskedOnce = (conversation, texts) =>
  assert.deepEqual(
    timesAsked(conversation, texts),
    texts.map(() => 1),
    JSON.stringify(conversation),
  );
