import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { inspectChatComposer } from "../../server/features/sessions/session-chat-input.js";
import { parseSessionActivity } from "../../server/features/sessions/session-activity.js";
import { nativePromptState } from "../../server/features/sessions/native-prompt.js";
import {
  currentModel,
  modelPromptReady,
} from "../../server/features/models/model-parser.js";

// Codex draws its prompt as a purple » once Ultra is chosen for the conversation
// (/model › More reasoning… › Ultra); the transcript keeps ›. Screens of Codex
// 0.180.0 with a ChatGPT login.
const { idle, draft, busy, busyDraft, held, after, max } = JSON.parse(
  fs.readFileSync(
    new URL("../fixtures/tui-input/codex-0180-ultra.json", import.meta.url),
  ),
);

test("the Codex Ultra prompt reads like the normal composer", () => {
  assert.match(idle.raw, /»/);
  assert.deepEqual(inspectChatComposer("codex", idle.raw, idle.pane), {
    state: "empty",
    text: "",
  });
  assert.deepEqual(inspectChatComposer("codex", draft.raw, draft.pane), {
    state: "text",
    text: "hello draft",
  });
  assert.equal(nativePromptState("codex", idle).state, "empty");
  assert.equal(currentModel("codex", idle.raw), "GPT-6.3 Astra ultra");
  // With a draft the row below the footer holds only the warning notice at its right.
  assert.match(draft.raw, /\n {40,}⚠ /);
  assert.equal(currentModel("codex", draft.raw), "GPT-6.3 Astra ultra");
  assert.equal(modelPromptReady("codex", idle.raw), true);
  assert.equal(modelPromptReady("codex", draft.raw), false);
  assert.equal(parseSessionActivity("codex", idle.raw).state, "idle");
  assert.equal(parseSessionActivity("codex", draft.raw).state, "idle");
});

test("a turn at Ultra reads as working, with a draft and with a held message", () => {
  for (const [name, frame, composer] of [
    ["busy", busy, { state: "empty", text: "" }],
    ["busyDraft", busyDraft, { state: "text", text: "AP_PROBE_SECOND" }],
    ["held", held, { state: "empty", text: "" }],
  ]) {
    assert.match(frame.raw, /»/, name);
    assert.equal(parseSessionActivity("codex", frame.raw).state, "working", name);
    assert.deepEqual(inspectChatComposer("codex", frame.raw, frame.pane), composer, name);
    // The footer names the conversation after the directory.
    assert.equal(currentModel("codex", frame.raw), "GPT-6.3 Astra ultra", name);
  }
  assert.match(held.raw, /Queued follow-up inputs\n.*↳ .*AP_PROBE_SECOND/);
  assert.equal(parseSessionActivity("codex", after.raw).state, "idle");
  assert.deepEqual(inspectChatComposer("codex", after.raw, after.pane), {
    state: "empty",
    text: "",
  });
  // Max on a model without Ultra: an orange ›.
  assert.match(max.raw, /\x1b\[38;2;255;178;66m›/);
  assert.equal(currentModel("codex", max.raw), "GPT-5.6 Luna max");
  assert.equal(inspectChatComposer("codex", max.raw, max.pane).state, "empty");
  assert.equal(parseSessionActivity("codex", max.raw).state, "idle");
});

test("a » that is not Codex's styled prompt stays unread", () => {
  const typed = idle.raw.replace("\x1b[1m\x1b[38;2;186;130;255m»\x1b[0m ", "» ");
  assert.notEqual(typed, idle.raw);
  assert.equal(inspectChatComposer("codex", typed, idle.pane).state, "unknown");
});

test("the Ultra prompt also reads in a 256-color tmux", () => {
  const styled = "\x1b[1m\x1b[38;2;186;130;255m»\x1b[0m ";
  const palette = (raw) => raw.replace(styled, "\x1b[1m\x1b[38;5;141m»\x1b[0m ");
  assert.ok(idle.raw.includes(styled) && draft.raw.includes(styled));
  assert.equal(inspectChatComposer("codex", palette(idle.raw), idle.pane).state, "empty");
  assert.deepEqual(inspectChatComposer("codex", palette(draft.raw), draft.pane), {
    state: "text",
    text: "hello draft",
  });
});

// Codex 0.180.0 draws an orange › on Max; Persistent keeps the bold ›.
for (const [name, model] of [
  ["codex-0180-max.json", "GPT-6.3 Astra max"],
  ["codex-0180-persistent.json", "GPT-6.3 Astra persistent"],
]) {
  test(`the Codex 0.180.0 composer reads in ${name}`, () => {
    const screens = JSON.parse(
      fs.readFileSync(new URL(`../fixtures/tui-input/${name}`, import.meta.url)),
    );
    assert.deepEqual(inspectChatComposer("codex", screens.idle.raw, screens.idle.pane), {
      state: "empty",
      text: "",
    });
    assert.deepEqual(
      inspectChatComposer("codex", screens.draft.raw, screens.draft.pane),
      { state: "text", text: "hello draft" },
    );
    assert.equal(nativePromptState("codex", screens.idle).state, "empty");
    assert.equal(currentModel("codex", screens.idle.raw), model);
    assert.equal(modelPromptReady("codex", screens.idle.raw), true);
    assert.equal(modelPromptReady("codex", screens.draft.raw), false);
    assert.equal(parseSessionActivity("codex", screens.idle.raw).state, "idle");
  });
}

test("an orange › that is not Codex's styled prompt stays unread", () => {
  const { idle: max } = JSON.parse(
    fs.readFileSync(
      new URL("../fixtures/tui-input/codex-0180-max.json", import.meta.url),
    ),
  );
  const styled = "\x1b[1m\x1b[38;2;255;178;66m›\x1b[0m ";
  assert.ok(max.raw.includes(styled));
  const typed = max.raw.replace(styled, "› ");
  assert.equal(inspectChatComposer("codex", typed, max.pane).state, "unknown");
});
