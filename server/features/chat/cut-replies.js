import { isStoppedRow } from "./stopped-row.js";

const plain = (text) => String(text ?? "").trim();
const time = (value) => (typeof value === "number" ? value : Date.parse(value));

/**
 * Chat rows with the replies the CLI gave up unfinished (`cuts`, kept by
 * task-stop-store.js): Codex records none of a message that a new prompt or an interrupt
 * cut short. Each stands before the user message `before` that came in between, else
 * before the record of its interrupted turn `run`. A place on another page of the
 * history shows nothing here, and text the CLI did record is not repeated.
 */
export function withCutReplies(messages, cuts) {
  if (!cuts.length || !messages?.length) return messages;
  const ids = new Set(messages.map((row) => row.id));
  const places = new Map();
  for (const cut of cuts) {
    const key = cut.before ? `row ${cut.before}` : `turn ${cut.run}`;
    places.set(key, [...(places.get(key) ?? []), cut]);
  }
  return messages.flatMap((row, index) => {
    const here = [
      ...(places.get(`row ${row.id}`) ?? []),
      ...((isStoppedRow(row) && row.turn && places.get(`turn ${row.turn}`)) || []),
    ];
    const previous = messages[index - 1];
    const recorded = ({ id, text }) =>
      ids.has(id) ||
      (previous?.role === "assistant" && plain(previous.text).startsWith(plain(text)));
    const rows = here.flatMap(({ at, replies = [] }) => {
      const place = time(row.timestamp);
      // The report of the cut comes a moment after the message that caused it.
      const timestamp = Number.isFinite(place) ? Math.min(at, place) : at;
      return replies
        .filter((reply) => !recorded(reply))
        .map((reply) => ({ ...reply, role: "assistant", timestamp }));
    });
    return rows.length ? [...rows, row] : [row];
  });
}
