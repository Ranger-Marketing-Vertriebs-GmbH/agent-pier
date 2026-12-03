import test from "node:test";
import assert from "node:assert/strict";
import { codexImageInput } from "../../server/features/chat/codex-image-input.js";

// The app-server's userMessage content as Codex records it (tests/fixtures/chat-delivery,
// Codex CLI 0.169.1; the 0.173.0 schema names the same fields).
const image = { type: "image", url: "data:image/png;base64,AQID", detail: null };
const text = {
  type: "text",
  text: "[Image #1] Inspect 🐈 and literal [Image #2]",
  text_elements: [{ byteRange: { start: 0, end: 10 }, placeholder: "[Image #1]" }],
};
test("only explicit image chips and embedded image bytes provide native input evidence", () => {
  assert.equal(
    codexImageInput([image, text]).imageInput.text,
    "Inspect 🐈 and literal [Image #2]",
  );
  for (const content of [
    null,
    [],
    [text],
    [image],
    [image, image, text],
    [image, { ...text, text_elements: [] }],
    [image, { ...text, text_elements: [null] }],
    [
      image,
      {
        ...text,
        text_elements: [{ byteRange: { start: 1, end: 11 }, placeholder: "[Image #1]" }],
      },
    ],
    [image, { ...text, text: "Literal [Image #1]" }],
    [{ ...image, url: "https://example.invalid/image.png" }, text],
    [{ ...image, url: "data:image/png;base64,!invalid" }, text],
    [image, text, { type: "text", text: "another block" }],
  ])
    assert.deepEqual(codexImageInput(content), {});
});

test("field names of older Codex releases are not image evidence", () => {
  const older = [
    [{ type: "image", image_url: image.url }, text],
    [{ type: "image", imageUrl: image.url }, text],
    [image, { ...text, text_elements: undefined, textElements: text.text_elements }],
    [
      image,
      {
        ...text,
        text_elements: [{ byte_range: { start: 0, end: 10 }, placeholder: "[Image #1]" }],
      },
    ],
  ];
  for (const content of older) assert.deepEqual(codexImageInput(content), {});
});
