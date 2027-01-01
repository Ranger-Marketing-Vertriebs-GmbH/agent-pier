import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { normalizeCodex } from "../../server/features/chat/history-parsers.js";
import { normalizeChatText } from "../../server/features/sessions/session-chat-input.js";
import { codexReplyObserver } from "../../server/features/requests/codex-reply-stream.js";
import {
  openQuestions,
  questionId,
  readQuestions,
  readReplies,
  writeReplies,
} from "../../server/features/clis/codex/question-reply.js";
import {
  answeredInHistory,
  questionCards,
  shownUserText,
} from "../../web/features/chat/codex-questions.js";
import { appendStopNotes } from "../../web/features/chat/stop-notes.js";

// The item as Codex 0.180.0 wrote it to its rollout with a ChatGPT login.
const question = (id, questions = [{ title: "Which label?", options: ["A", "B"] }]) => ({
  type: "agentMessage",
  id,
  text: "Which label?\n- A\n- B",
  phase: "final_answer",
  delivery: "async",
  questions,
});
const user = (id, text) => ({
  type: "userMessage",
  id,
  content: [{ type: "text", text }],
});
const rows = (...items) =>
  normalizeCodex({ id: "thread", turns: [{ id: "turn", items }] }).messages;
const reply = (source, answer = "A", index = 0) =>
  writeReplies([{ id: questionId(source, index), question: "Which label?", answer }]);

test("Codex's question keeps its text and gets its structure", () => {
  const [row] = rows(question("call_1"));
  assert.equal(row.text, "Which label?\n- A\n- B");
  assert.deepEqual(row.questions, [{ title: "Which label?", options: ["A", "B"] }]);
  assert.match(row.questionDeliveryId, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  // Every browser and every read gets the same id, and each question its own.
  assert.equal(row.questionDeliveryId, rows(question("call_1"))[0].questionDeliveryId);
  assert.notEqual(row.questionDeliveryId, rows(question("call_2"))[0].questionDeliveryId);
});

test("an unreadable structure leaves the plain text", () => {
  for (const broken of [
    null,
    undefined,
    [],
    {},
    "Which?",
    [{}],
    [null],
    [{ title: " " }],
    [{ title: "Which?", options: "A" }],
    [{ title: "Which?", options: ["A", 2] }],
    [{ title: "Which?", options: ["A", " "] }],
    [{ title: "Which?" }, { question: "What?" }],
  ]) {
    const [row] = rows(question("call_1", broken ?? null));
    assert.equal(row.text, "Which label?\n- A\n- B");
    assert.equal("questions" in row, false, JSON.stringify(broken));
    assert.deepEqual(openQuestions([row]), []);
  }
  assert.deepEqual(readQuestions([{ title: "Why?" }, { title: "Who?", options: null }]), [
    { title: "Why?", options: [] },
    { title: "Who?", options: [] },
  ]);
});

test("an answer has the form of Codex's own", () => {
  // context-fragments/src/answered_question.rs of rust-v0.180.0.
  const id = '["request_user_input_async","call_1",0]';
  assert.equal(questionId("call_1", 0), id);
  assert.equal(
    writeReplies([{ id, question: "Use $foo or @bar?\nNow?", answer: " Use $baz " }]),
    "<send_user_message_question_reply>\n" +
      '[{"answer":"Use $baz","question":"Use \\u0024foo or \\u0040bar? Now?",' +
      '"questionItemId":"[\\"request_user_input_async\\",\\"call_1\\",0]"}]\n' +
      "</send_user_message_question_reply>",
  );
  // 512 bytes of the question at most, and never half a character.
  const [long] = readReplies(
    writeReplies([{ id, question: `a${"é".repeat(400)}`, answer: "x" }]),
  );
  assert.equal(long.question, `a${"é".repeat(255)}`);
});

test("any answer survives the way through the terminal", () => {
  fc.assert(
    fc.property(
      fc.string({ unit: "binary" }).filter((text) => text.trim()),
      fc.string({ unit: "binary" }),
      (answer, title) => {
        const text = writeReplies([{ id: "q", question: title, answer }]);
        assert.equal(normalizeChatText(text), text);
        assert.equal(readReplies(text)[0].answer, answer.trim());
      },
    ),
  );
});

test("only a whole envelope is an answer", () => {
  const one = '{"questionItemId":"q","question":"Which?","answer":"A"}';
  const wrap = (json) =>
    `<send_user_message_question_reply>${json}</send_user_message_question_reply>`;
  const read = [{ id: "q", question: "Which?", answer: "A" }];
  assert.deepEqual(readReplies(wrap(one)), read);
  assert.deepEqual(readReplies(` \n${wrap(`[${one}]`)}\n`), read);
  assert.deepEqual(
    readReplies(
      `# Context from my IDE setup:\n\nx\n## My request for Codex:\n${wrap(one)}`,
    ),
    read,
  );
  for (const other of [
    undefined,
    "A",
    wrap("[]"),
    wrap("{}"),
    wrap(`[${one},null]`),
    wrap("not json"),
    `Quoted: ${wrap(one)}`,
    `${wrap(one)} and more`,
  ])
    assert.equal(readReplies(other), null, String(other));
});

test("a question is settled as in Codex's terminal", () => {
  const two = question("call_1", [
    { title: "Which?", options: ["A"] },
    { title: "Why?" },
  ]);
  const open = (...items) =>
    openQuestions(rows(...items)).flatMap((card) => card.questions.map(({ id }) => id));
  const [first, second] = [0, 1].map((index) => questionId("call_1", index));
  const other = questionId("call_2", 0);
  const message = { type: "agentMessage", id: "m", text: "Going on." };
  assert.deepEqual(open(two, message), [first, second]);
  // An answer settles its own question alone.
  assert.deepEqual(open(two, user("u", reply("call_1")), message), [second]);
  assert.deepEqual(open(two, question("call_2"), user("u", reply("call_2"))), [
    first,
    second,
  ]);
  // Older desktop answers name the message.
  const whole = writeReplies([{ id: "call_1", question: "Which?", answer: "A" }]);
  assert.deepEqual(open(two, user("u", whole)), []);
  // Any other message settles what was asked before it, a shell command nothing.
  assert.deepEqual(open(two, user("u", "Never mind"), question("call_2")), [other]);
  const shell = {
    type: "commandExecution",
    id: "s",
    source: "userShell",
    command: "/bin/zsh -lc ls",
    status: "completed",
  };
  assert.deepEqual(open(two, shell), [first, second]);
});

test("a card leaves with its answer and returns when that did not arrive", () => {
  const messages = rows(question("call_1"));
  const item = (status) => ({ id: "d", status, text: reply("call_1") });
  const shown = (delivery) => questionCards(messages, delivery).length;
  assert.equal(shown({ outbox: null, recent: [] }), 1);
  assert.equal(shown({ outbox: item("waiting") }), 0);
  for (const status of ["pending", "handed-off", "accepted", "uncertain"])
    assert.equal(shown({ recent: [item(status)] }), 0, status);
  for (const status of ["rejected", "absent"])
    assert.equal(shown({ recent: [item(status)] }), 1, status);
  assert.equal(shown({ outbox: { ...item("waiting"), text: "Hello" } }), 1);
});

test("the answer of another browser replaces this browser's own", () => {
  const item = { id: "d", status: "accepted", text: reply("call_1", "B") };
  const asked = question("call_1");
  assert.equal(answeredInHistory(item, rows(asked)), false);
  const messages = rows(asked, user("u", reply("call_1", "A")));
  assert.equal(answeredInHistory(item, messages), true);
  assert.equal(answeredInHistory({ ...item, status: "uncertain" }, messages), false);
  assert.equal(answeredInHistory({ ...item, text: "Hello" }, messages), false);
});

test("the chat shows an answer below its question", () => {
  assert.equal(shownUserText(reply("call_1")), "> Which label?\n\nA");
  assert.equal(shownUserText("Hello"), "Hello");
});

test("an answer carries no stop note: it must stand alone", () => {
  const notes = [{ id: "n", text: "Stopped: build" }];
  const text = reply("call_1");
  assert.deepEqual(appendStopNotes(text, notes), { text, stopNoteIds: [] });
});

test("the live reply does not show a question's text before its card", () => {
  const calls = [];
  const observe = codexReplyObserver({
    streamText: (id, text) => calls.push([id, text]),
    streamEnd: (id) => calls.push([id]),
  });
  const complete = (item) => observe({ method: "item/completed", params: { item } });
  complete(question("call_1"));
  complete(question("call_2", null));
  assert.deepEqual(calls, [["call_1"], ["call_2", "Which label?\n- A\n- B"], ["call_2"]]);
});
