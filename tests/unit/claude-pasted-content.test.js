import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeClaude } from "../../server/features/chat/history-parsers.js";
import {
  deliveryMatches,
  visibleDeliveries,
} from "../../web/features/chat/chat-draft.js";
import { deliveryContentMatches } from "../../web/features/chat/delivery-content.js";

// Synthetic text in the shape Claude Code 2.1.288 writes for bracketed pastes.
const wrap = (text, id = "e8ae") =>
  `\n\n<pasted_content id="${id}">\n${text}\n</pasted_content id="${id}">\n`;
const now = Date.parse("2026-10-03T08:00:00.000Z");
const item = (text) => ({
  id: "delivery",
  text,
  baselineIds: [],
  clientCreatedAt: new Date(now).toISOString(),
});
const row = (text) => ({ role: "user", id: "m", timestamp: now + 1, text });

test("a pasted multi-line message matches its delivery without the paste wrapper", () => {
  const delivery = item("a\nb\nc");
  const message = row(wrap("a\nb\nc"));
  assert.equal(deliveryMatches([delivery], [message]).get("delivery"), "m");
  assert.deepEqual(visibleDeliveries([delivery], [message]), []);
  assert.equal(deliveryContentMatches(delivery, message, true), true);
});

test("an unwrapped two-line message still matches as before", () => {
  const delivery = item("a\nb");
  const message = row("a\nb");
  assert.equal(deliveryMatches([delivery], [message]).get("delivery"), "m");
  assert.equal(deliveryContentMatches(delivery, message, true), true);
});

test("text that only mentions the paste tag or uses mismatched ids stays untouched", () => {
  const mention = 'Explain <pasted_content id="e8ae"> please';
  assert.equal(deliveryContentMatches(item("Explain"), row(mention)), false);
  assert.equal(deliveryContentMatches(item(mention), row(mention), true), true);
  const mismatched =
    '\n\n<pasted_content id="e8ae">\na\nb\nc\n</pasted_content id="0874">\n';
  assert.equal(deliveryContentMatches(item("a\nb\nc"), row(mismatched)), false);
  const unbounded = wrap("a\nb\nc", "not-hex");
  assert.equal(deliveryContentMatches(item("a\nb\nc"), row(unbounded)), false);
  // Claude's ids are exactly four hex digits; other lengths are ordinary text.
  for (const id of ["ab", "e8ae0"])
    assert.equal(
      deliveryContentMatches(item("a\nb\nc"), row(wrap("a\nb\nc", id))),
      false,
    );
});

test("several pasted segments and a paste after typed text are unwrapped in place", () => {
  const twice = `${wrap("one\ntwo\nthree")}${wrap("four\nfive\nsix", "0874")}`;
  assert.equal(
    deliveryContentMatches(item("one\ntwo\nthree\nfour\nfive\nsix"), row(twice), true),
    true,
  );
  const typed = `Look at this:${wrap("x\ny\nz")}`;
  assert.equal(deliveryContentMatches(item("Look at this:\nx\ny\nz"), row(typed)), true);
});

test("Claude history strips the paste wrapper from strings, text blocks and queued prompts", () => {
  const text = "first line\nsecond line\nthird line";
  const records = [
    { type: "user", uuid: "string", message: { role: "user", content: wrap(text) } },
    {
      type: "user",
      uuid: "blocks",
      message: { role: "user", content: [{ type: "text", text: wrap(text, "0874") }] },
    },
    {
      type: "attachment",
      uuid: "attachment",
      attachment: {
        type: "queued_command",
        prompt: wrap(text, "1a2b"),
        source_uuid: "queued",
        commandMode: "prompt",
        origin: { kind: "human" },
      },
    },
    {
      type: "assistant",
      uuid: "reply",
      message: { id: "reply", role: "assistant", content: wrap(text) },
    },
  ];
  assert.deepEqual(
    normalizeClaude(records).messages.map((m) => [m.id, m.text]),
    [
      ["string", text],
      ["blocks:0", text],
      ["queued", text],
      ["reply", wrap(text)],
    ],
  );
  const mention = 'The tag <pasted_content id="e8ae"> is literal';
  assert.equal(
    normalizeClaude([{ type: "user", uuid: "u", message: { content: mention } }])
      .messages[0].text,
    mention,
  );
});

// Real records from Claude Code 2.1.335 for texts AgentPier pasted (synthetic text).
const recorded = JSON.parse(
  readFileSync(
    new URL("../fixtures/chat-delivery/claude-pasted-content.json", import.meta.url),
    "utf8",
  ),
).cases;

test("every paste shape Claude 2.1.335 records clears its delivery", () => {
  assert.ok(recorded.some((c) => c.content.startsWith("<pasted_content id=")));
  assert.ok(recorded.some((c) => c.content.startsWith("\n\n<pasted_content id=")));
  for (const { name, sent, content } of recorded) {
    const [message] = normalizeClaude([
      { type: "user", uuid: "m", message: { role: "user", content } },
    ]).messages;
    assert.doesNotMatch(message.text, /pasted_content/, name);
    const delivery = item(sent);
    const row = { ...message, timestamp: now + 1 };
    assert.equal(deliveryMatches([delivery], [row]).get("delivery"), "m", name);
    assert.equal(deliveryContentMatches(delivery, row, true), true, name);
    // The cached raw row (before the server unwrapped it) matches as well.
    assert.equal(deliveryContentMatches(delivery, { ...row, text: content }, true), true);
  }
});

test("a queued paste row does not clear a delivery with other content", () => {
  const queued = recorded.find((c) => c.name === "queued terminal");
  const native = row(queued.content);
  const changed = queued.sent.replace("(present)", "(missing)");
  assert.equal(deliveryContentMatches(item(changed), native), false);
  assert.equal(deliveryContentMatches(item(changed), native, true), false);
  const tabs = recorded.find((c) => c.name === "queued tabs");
  // Claude turns a tab into four spaces; other whitespace changes stay differences.
  assert.equal(deliveryContentMatches(item(tabs.sent), row(tabs.content), true), true);
  assert.equal(
    deliveryContentMatches(
      item(tabs.sent.replaceAll("\t", "  ")),
      row(tabs.content),
      true,
    ),
    false,
  );
});

test("pastes with text around them, several pastes and broken tags unwrap like Claude", () => {
  const open = (id) => `<pasted_content id="${id}">\n`;
  const close = (id) => `\n</pasted_content id="${id}">`;
  const cases = [
    [`${open("a1b2")}x\ny${close("a1b2")}`, "x\ny"],
    [`Intro:${open("a1b2")}x\ny${close("a1b2")}after`, "Intro:\nx\ny\nafter"],
    [`Intro:\n${open("a1b2")}x${close("a1b2")}\nafter`, "Intro:\nx\nafter"],
    [`${open("a1b2")}x${close("a1b2")}${open("c3d4")}y${close("c3d4")}`, "x\ny"],
    [`${open("a1b2")}x${close("a1b2")}\n\n\nend`, "x\n\nend"],
    [`${open("a1b2")}x${close("c3d4")}`, `${open("a1b2")}x${close("c3d4")}`],
    [`${open("a1b2")}x`, `${open("a1b2")}x`],
  ];
  for (const [content, text] of cases) {
    assert.equal(
      normalizeClaude([{ type: "user", uuid: "u", message: { content } }]).messages[0]
        .text,
      text,
      JSON.stringify(content),
    );
    assert.equal(deliveryContentMatches(item(text), row(content), true), true);
  }
});
