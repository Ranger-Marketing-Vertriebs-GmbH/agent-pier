import test from "node:test";
import assert from "node:assert/strict";
import { normalizeOpenCode } from "../../server/features/chat/opencode-rows.js";
import {
  NATIVE,
  openCodeHistory,
  recordedMessages,
  reply,
  user,
} from "../helpers/opencode-history-fixture.js";

const error = { type: "provider.quota", message: "You exceeded your current quota." };
const idle = (id, extra = {}) => ({
  id: `msg_${id}`,
  time: { created: 4000 },
  type: "idle",
  outcome: "failed",
  error,
  ...extra,
});
const notices = (messages) => messages.filter((row) => row.notice === "provider-error");

test("a provider's refusal shows once, as a failed reply", () => {
  const { messages } = normalizeOpenCode({ messages: recordedMessages() });
  const refused = recordedMessages().find((message) => message.error?.status === 401);
  assert.deepEqual(notices(messages), [
    {
      id: `opencode-error:${refused.id}`,
      role: "assistant",
      text: "Incorrect API key provided.",
      status: "failed",
      notice: "provider-error",
      timestamp: refused.time.completed,
    },
  ]);
  assert.equal(messages.at(-1), notices(messages)[0]);
});

test("the refusal follows what the reply had said", () => {
  const { messages } = normalizeOpenCode({
    messages: [
      user("ask"),
      reply("half", [{ type: "text", text: "Half an answer" }], { error }),
      idle("end"),
    ],
  });
  assert.deepEqual(
    messages.map(({ text }) => text),
    ["ask", "Half an answer", error.message],
  );
});

test("a turn that failed without a reply shows its error from its end", () => {
  const { messages } = normalizeOpenCode({
    messages: [
      user("ask"),
      reply("refused", [], { error }),
      idle("one"),
      user("again"),
      { id: "msg_c", time: { created: 1 }, type: "compaction", status: "failed", error },
      idle("two"),
    ],
  });
  assert.deepEqual(
    notices(messages).map(({ id }) => id),
    ["opencode-error:msg_refused", "opencode-error:msg_two"],
  );
});

test("a stopped turn is a note and no refusal; an error without a type stays quiet", () => {
  const aborted = { type: "aborted", message: "Step interrupted" };
  const { messages } = normalizeOpenCode({
    messages: [
      reply("stopped", [], { error: aborted }),
      idle("end", { outcome: "interrupted", error: aborted }),
      reply("odd", [], { error: "text" }),
      idle("odd-end", { error: null }),
    ],
  });
  assert.deepEqual(
    messages.map(({ role, notice, text }) => [role, notice, text]),
    [["note", "stopped", ""]],
  );
});

test("a page boundary between a refused reply and its end does not repeat it", async (t) => {
  const f = await openCodeHistory(t);
  const newest = Array.from({ length: 49 }, (_, i) => user(`m${i}`));
  // Exactly 50 messages from the end of the refused turn on.
  f.add({}, [user("ask"), reply("refused", [], { error }), idle("end"), ...newest]);
  const rows = (await f.pages()).flat();
  assert.equal(rows.length, 51);
  assert.deepEqual(
    notices(rows).map(({ id }) => id),
    ["opencode-error:msg_refused"],
  );
  assert.equal((await f.history.readPage(f.session, NATIVE)).messages.length, 50);
});
