import { isStoppedRow, stoppedRow } from "./stopped-row.js";

// The CLI's record of an interrupt carries its own clock reading, on this computer.
const SLACK_MS = 2000;

/** Whether the CLI's record `row` is of the stop `mark` (a turn id where it has one). */
function recordOf(row, mark) {
  if (row.turn) return row.turn === mark.run;
  const at =
    typeof row.timestamp === "number" ? row.timestamp : Date.parse(row.timestamp);
  return at >= mark.since - 1 && at <= mark.at + SLACK_MS;
}

/**
 * Chat rows with the answers the owner stopped in the chat (`marks`, kept by
 * task-stop-store.js). The CLI's own record of the interrupt says where an answer was
 * stopped; the mark adds that the owner did it, and the text the CLI did not keep
 * (Codex). Only a stop the CLI did not record gets a row of its own, after the message
 * that was the newest then.
 */
export function withAnswerStops(messages, marks) {
  if (!marks.length || !messages?.length) return messages;
  const open = new Set(marks);
  const ids = new Set(messages.map((row) => row.id));
  const texts = (mark) =>
    (mark.replies ?? [])
      .filter((reply) => !ids.has(reply.id))
      .map((reply) => ({ ...reply, role: "assistant", timestamp: mark.at }));
  const rows = messages.flatMap((row) => {
    const mark = isStoppedRow(row) && [...open].find((entry) => recordOf(row, entry));
    if (!mark) return [row];
    open.delete(mark);
    return [...texts(mark), { ...row, by: "owner" }];
  });
  for (const mark of open) {
    const index = mark.after ? rows.findIndex((row) => row.id === mark.after) : -1;
    if (index < 0) continue;
    const row = stoppedRow(mark.id, { by: "owner", timestamp: mark.at });
    rows.splice(index + 1, 0, ...texts(mark), row);
  }
  return rows;
}
