import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { deliveryMatches, deliveryNotices } from "../../web/features/chat/chat-draft.js";
import {
  COMMAND_NOTICE_MS,
  deliveryView,
  retiredCommand,
} from "../../web/features/chat/delivery-confirmation.js";

// Receipts and chat rows of `!` commands as Claude Code 2.1.358 produced them
// (tests/fixtures/chat-delivery/claude-bash-mode.json).
const recorded = JSON.parse(
  fs.readFileSync(
    new URL("../fixtures/chat-delivery/claude-bash-mode.json", import.meta.url),
    "utf8",
  ),
);
const item = (delivery) => ({
  id: delivery.row.replace(/^.{8}/, "delivery"),
  text: delivery.text,
  baselineIds: [],
  clientCreatedAt: new Date(delivery.receipt.observation.startedAt - 50).toISOString(),
  ...delivery.receipt,
});
const items = recorded.deliveries.map(item);
const time = (message) => Date.parse(message.timestamp);
/** The chat rows the browser had loaded at `now`: Claude writes a command's row at its end. */
const rowsAt = (now) => {
  const output = recorded.messages.filter((message) => message.shellOutput);
  return recorded.messages.filter((message, index) => {
    if (message.shellOutput) return time(message) <= now;
    const next = recorded.messages[index + 1];
    return (output.includes(next) ? time(next) : time(message)) <= now;
  });
};
const shown = (delivery, messages, now) =>
  deliveryNotices({ recent: [delivery], outbox: null }, messages).filter(
    (entry) => !retiredCommand(entry, now),
  );

test("every recorded ! command matches the row Claude wrote for it", () => {
  const matches = deliveryMatches(items, recorded.messages);
  for (const [index, delivery] of recorded.deliveries.entries())
    assert.equal(matches.get(items[index].id), delivery.row, delivery.label);
});

test("the card of a running ! command stays until its row arrives", () => {
  const running = items.find((entry) => entry.text.startsWith("! sleep 20"));
  const during = running.acceptedAt + 10_000;
  // Ten seconds into the command the transcript holds nothing of it.
  const before = rowsAt(during);
  assert.equal(
    before.some((message) => message.text === running.text),
    false,
  );
  assert.equal(deliveryView(running, during), "accepted");
  assert.deepEqual(shown(running, before, during), [running]);
  // The row and its output arrive together once the command ended.
  const after = running.acceptedAt + 21_000;
  assert.deepEqual(shown(running, rowsAt(after), after), []);
});

test("a ! command that never gets a row leaves with the next user row", () => {
  // Interrupted with Esc, Claude records nothing and puts the command back in its prompt.
  const interrupted = { ...items[0], id: "interrupted", text: "! sleep 30" };
  const later = interrupted.acceptedAt + 60_000;
  assert.deepEqual(shown(interrupted, [], later), [interrupted]);
  const next = {
    id: "next",
    role: "user",
    text: "Something else",
    timestamp: new Date(later).toISOString(),
  };
  assert.deepEqual(shown(interrupted, [next], later + 1000), []);
});

test("a local command without a row still retires after its notice", () => {
  const status = { ...items[0], id: "status", text: "/status" };
  assert.deepEqual(shown(status, [], status.acceptedAt), [status]);
  assert.deepEqual(shown(status, [], status.acceptedAt + COMMAND_NOTICE_MS), []);
});
