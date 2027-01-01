import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeClaude,
  normalizeCodex,
} from "../../server/features/chat/history-parsers.js";
import { withAnswerStops } from "../../server/features/chat/answer-stops.js";
import { stoppedRow } from "../../server/features/chat/stopped-row.js";
import { receiptAdvances } from "../../web/features/chat/delivery-confirmation.js";
import { auditEvent } from "../../server/features/audit/audit-schema.js";

const at = Date.parse("2027-01-01T12:00:00.000Z");
const iso = (ms) => new Date(at + ms).toISOString();

test("Claude Code's interrupt record is a note, not a message of the user", () => {
  const user = (uuid, content) => ({
    type: "user",
    uuid,
    timestamp: iso(0),
    message: { role: "user", content },
  });
  for (const marker of [
    "[Request interrupted by user]",
    "[Request interrupted by user for tool use]",
  ]) {
    const { messages } = normalizeClaude([
      user("u1", "go"),
      user("m1", [{ type: "text", text: marker }]),
      user("u2", `What does "${marker}" mean?`),
    ]);
    assert.deepEqual(
      messages.map((row) => [row.id, row.role, row.notice ?? null, row.text]),
      [
        ["u1", "user", null, "go"],
        ["m1", "note", "stopped", ""],
        ["u2", "user", null, `What does "${marker}" mean?`],
      ],
    );
  }
});

test("an interrupted Codex turn ends with a note that names it", () => {
  const turn = (id, status) => ({
    id,
    status,
    items: [
      { type: "userMessage", id: `m-${id}`, content: [{ type: "text", text: id }] },
    ],
  });
  const { messages } = normalizeCodex({
    id: "t",
    turns: [turn("a", "interrupted"), turn("b", "completed")],
  });
  assert.deepEqual(
    messages.map((row) => row.notice ?? row.text),
    ["a", "stopped", "b"],
  );
  assert.equal(messages[1].turn, "a");
});

test("each stop marks its own record, and none of another time or turn", () => {
  const rows = [
    { id: "u1", role: "user", text: "one" },
    stoppedRow("esc", { timestamp: iso(0) }),
    { id: "u2", role: "user", text: "two" },
    stoppedRow("button", { timestamp: iso(60_000) }),
  ];
  const mark = { id: "answer:t2", run: "t2", since: at + 59_000, at: at + 60_300 };
  assert.deepEqual(
    withAnswerStops(rows, [{ ...mark, after: "u2" }]).map((row) => row.by ?? row.id),
    ["u1", "esc", "u2", "owner"],
  );
  const codex = [stoppedRow("r1", { turn: "t1" }), stoppedRow("r2", { turn: "t2" })];
  assert.deepEqual(
    withAnswerStops(codex, [mark]).map((row) => row.by ?? null),
    [null, "owner"],
  );
  // A mark whose place is on another page of the history shows nothing here.
  assert.deepEqual(withAnswerStops([rows[0]], [{ ...mark, after: "gone" }]), [rows[0]]);
});

test("a message the CLI gave back waits again in the browser, nothing else does", () => {
  const pending = { status: "pending", waiting: "queue" };
  assert.equal(receiptAdvances("handed-off", { ...pending, returned: true }), true);
  assert.equal(receiptAdvances("handed-off", pending), false);
  assert.equal(receiptAdvances("accepted", { ...pending, returned: true }), false);
});

test("the audit log names a stopped answer", () => {
  const event = auditEvent({
    action: "session.updated",
    resourceType: "session",
    resourceId: "s1",
    outcome: "success",
    source: "user",
    details: { kind: "answer-stop" },
  });
  assert.equal(event.details.kind, "answer-stop");
});
