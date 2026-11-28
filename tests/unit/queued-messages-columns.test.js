import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { migrateAssistants } from "../../server/features/assistants/assistant-schema.js";
import { QueuedMessages } from "../../server/features/assistants/queued-messages.js";

// The queue's table gains columns over time (assistant-schema.js). A build writes
// only the columns it knows by name, so it still queues on a table a newer build
// has widened: a downgrade keeps the queue working.
test("a message is queued on a table that a newer build gave a further column", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys=OFF");
  migrateAssistants(db);
  db.exec("ALTER TABLE queued_messages ADD COLUMN later_column TEXT");
  const queued = new QueuedMessages(db, () => 1795000000000);
  const first = queued.put(
    "c1",
    { text: "The device is back", teamAllowed: false, attachments: [] },
    "device-hand-back",
  );
  assert.equal(first.text, "The device is back");
  assert.equal(first.state, "waiting");
  assert.equal(first.origin, "device-hand-back");
  assert.equal(first.retrying, false);
  assert.equal(first.deliverableSince, null);
  // An append replaces the row through the same statement.
  const joined = queued.put("c1", {
    text: "And open the cart",
    teamAllowed: true,
    attachments: ["a1"],
    appendId: "p1",
  });
  assert.equal(joined.text, "The device is back\nAnd open the cart");
  assert.equal(joined.origin, null);
  assert.equal(joined.teamAllowed, true);
  assert.deepEqual(joined.attachments, ["a1"]);
  assert.equal(joined.lastAppend, "p1");
  assert.equal(joined.createdAt, first.createdAt);
});

test("no statement of the queue relies on the order or number of its columns", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../../server/features/assistants/queued-messages.js", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /INSERT INTO queued_messages\s+VALUES/);
});
