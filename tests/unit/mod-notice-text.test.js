import test from "node:test";
import assert from "node:assert/strict";
import { acceptedNoticeText } from "../../server/features/notifications/push-validation.js";

const current = { kind: "session-message", title: "Hello", preview: "World" };

test("an accepted answer is merged onto the current value, so kind survives", () => {
  assert.deepEqual(acceptedNoticeText({ title: "T", preview: "P" }, current), {
    kind: "session-message",
    title: "T",
    preview: "P",
  });
});

test("a missing part is left as it was; an empty preview removes the preview", () => {
  assert.deepEqual(acceptedNoticeText({ preview: "P" }, current), {
    ...current,
    preview: "P",
  });
  assert.deepEqual(acceptedNoticeText({ title: "T" }, current), {
    ...current,
    title: "T",
  });
  assert.deepEqual(acceptedNoticeText({ preview: "" }, current), {
    ...current,
    preview: "",
  });
  assert.deepEqual(acceptedNoticeText({ title: "", preview: "P" }, current), {
    ...current,
    preview: "P",
  });
  assert.deepEqual(acceptedNoticeText({}, current), current);
});

test("other keys are ignored, a part of the wrong type or size refuses the answer", () => {
  assert.deepEqual(acceptedNoticeText({ kind: "x", extra: 1, title: "T" }, current), {
    ...current,
    title: "T",
  });
  for (const answer of [
    { title: 5 },
    { preview: null },
    { title: "x".repeat(201) },
    { preview: "p".repeat(4001) },
    null,
    "text",
  ])
    assert.equal(acceptedNoticeText(answer, current), null);
});
