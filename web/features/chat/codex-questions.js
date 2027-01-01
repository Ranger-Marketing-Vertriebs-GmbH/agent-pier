import {
  openQuestions,
  readReplies,
  withoutAnswered,
} from "../../../server/features/clis/codex/question-reply.js";

// Deliveries that did not reach Codex: their question can be answered again.
const undelivered = ["rejected", "absent"];
const answeredBy = (texts) =>
  new Set(texts.flatMap((text) => readReplies(text) ?? []).map(({ id }) => id));

/**
 * The open questions of the transcript (`openQuestions`) without those an answer of this
 * browser is on its way to. An outbox message counts whatever its state: it may still go.
 */
export function questionCards(messages, { outbox, recent = [] }) {
  const open = openQuestions(messages);
  if (!open.length) return open;
  const sent = recent.filter(({ status }) => !undelivered.includes(status));
  if (outbox) sent.push(outbox);
  return withoutAnswered(open, answeredBy(sent.map(({ text }) => text)));
}

/** Whether `item` holds answers to questions, so that no composer should show its text. */
export const isQuestionAnswer = (item) => Boolean(readReplies(item.text));

/**
 * Whether the history holds an answer to the questions of the finished delivery `item`:
 * its own, or one given first in the terminal or another browser, which then counts.
 */
export function answeredInHistory(item, messages) {
  if (!["handed-off", "accepted", "rejected"].includes(item.status)) return false;
  const replies = readReplies(item.text);
  if (!replies) return false;
  const answered = answeredBy(
    messages.filter(({ role }) => role === "user").map(({ text }) => text),
  );
  return replies.some(({ id }) => answered.has(id));
}

/** The text of a user message, its answers each below the question as in Codex's TUI. */
export function shownUserText(text) {
  const replies = readReplies(text);
  if (!replies) return text;
  return replies.map(({ question, answer }) => `> ${question}\n\n${answer}`).join("\n\n");
}
