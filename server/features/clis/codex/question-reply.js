// Questions Codex asks without waiting (`request_user_input_async`, 0.180.0) and the
// answers to them. The question is an assistant message with the structure beside its
// text (`questions`); the answer is an ordinary user message in the envelope Codex's own
// TUI and desktop app send. Shared with the browser: nothing here may need Node.

const TOOL = "request_user_input_async";
const START = "<send_user_message_question_reply>";
const END = "</send_user_message_question_reply>";
// What Codex repeats of a question in its answer, in bytes.
const MAX_TITLE = 512;
// Codex's editor integration writes the open files before the message itself.
const IDE_CONTEXT = "# Context from my IDE setup:\n";
const IDE_REQUEST = "\n## My request for Codex:\n";

const filled = (value) => typeof value === "string" && Boolean(value.trim());

/** `[{ title, options }]` as Codex writes it, or null for anything else. */
export function readQuestions(value) {
  if (!Array.isArray(value) || !value.length) return null;
  const questions = value.map((question) => {
    const options = question?.options ?? [];
    return filled(question?.title) && Array.isArray(options) && options.every(filled)
      ? { title: question.title, options: [...options] }
      : null;
  });
  return questions.every(Boolean) ? questions : null;
}

/** The id Codex gives question `index` of the message `itemId`. */
export const questionId = (itemId, index) => JSON.stringify([TOOL, itemId, index]);

function shortTitle(title) {
  const bytes = new TextEncoder().encode(title);
  let end = Math.min(bytes.length, MAX_TITLE);
  // Never inside a character: its later bytes start with the bits 10.
  while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(0, end)).replace(/[\n\r]/g, " ");
}
const escaped = (value, characters) =>
  JSON.stringify(value).replace(
    characters,
    (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

/**
 * The message that answers `[{ id, question, answer }]`. As in Codex, `$` and `@` of the
 * model's question cannot mention a skill or a file; those of the user's answer can.
 */
export function writeReplies(replies) {
  const own = /[$@\x7f-\x9f]/g;
  const entries = replies.map(
    ({ id, question, answer }) =>
      `{"answer":${escaped(answer.trim(), /[\x7f-\x9f]/g)},` +
      `"question":${escaped(shortTitle(question), own)},` +
      `"questionItemId":${escaped(id, own)}}`,
  );
  return `${START}\n[${entries.join(",")}]\n${END}`;
}

/** The answers `[{ id, question, answer }]` a user message holds, or null if it is none. */
export function readReplies(message) {
  let text = typeof message === "string" ? message.trim() : "";
  if (text.startsWith(IDE_CONTEXT)) {
    const request = text.lastIndexOf(IDE_REQUEST);
    if (request < 0) return null;
    text = text.slice(request + IDE_REQUEST.length).trim();
  }
  if (!text.startsWith(START) || !text.endsWith(END)) return null;
  let replies;
  try {
    replies = [JSON.parse(text.slice(START.length, -END.length))].flat();
  } catch {
    return null;
  }
  const valid = (reply) =>
    [reply?.questionItemId, reply?.question, reply?.answer].every(
      (value) => typeof value === "string",
    );
  if (!replies.length || !replies.every(valid)) return null;
  return replies.map(({ questionItemId: id, question, answer }) => ({
    id,
    question,
    answer,
  }));
}

/** Without the questions that `ids` answer; older answers name the message alone. */
export const withoutAnswered = (cards, ids) =>
  cards
    .map((card) => ({
      ...card,
      questions: card.questions.filter(
        ({ id }) => !ids.has(id) && !ids.has(card.messageId),
      ),
    }))
    .filter(({ questions }) => questions.length);

/**
 * The questions still open after the transcript rows `messages`, by message:
 * `[{ messageId, deliveryId, questions: [{ id, title, options }] }]`. As in Codex's TUI
 * an answer settles its own question, any other message of the user settles all before
 * it, and a `!` command none. The end of the turn settles none here: Codex's TUI then
 * closes its editor, but the question stays on the screen and can still be answered.
 */
export function openQuestions(messages) {
  let open = [];
  for (const row of messages) {
    if (row.role === "assistant" && row.questions)
      open.push({
        messageId: row.id,
        deliveryId: row.questionDeliveryId,
        questions: row.questions.map((question, index) => ({
          ...question,
          id: questionId(row.id, index),
        })),
      });
    // A `!` command, as codex-user-shell.js writes its row.
    if (row.role !== "user" || row.text?.startsWith("! ")) continue;
    const replies = readReplies(row.text);
    open = replies ? withoutAnswered(open, new Set(replies.map(({ id }) => id))) : [];
  }
  return open;
}
