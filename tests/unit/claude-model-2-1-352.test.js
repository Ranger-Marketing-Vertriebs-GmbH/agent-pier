import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  currentModel,
  modelPromptReady,
  parseModelPicker,
} from "../../server/features/models/model-parser.js";

const rule = "─".repeat(46);
const screen = (transcript, draft = "") =>
  `${transcript}\n\n${rule}\n❯ ${draft}\n${rule}\n  ⏵⏵ auto mode on (shift+tab to cycle)`;

test("a reply or draft that quotes a dialog does not block the model picker", () => {
  for (const quote of [
    "⏺ The footer reads enter to confirm · esc to cancel",
    "⏺ Do you want me to continue?",
  ])
    assert.equal(modelPromptReady("claude", screen(quote)), true, quote);
  assert.equal(modelPromptReady("claude", screen("", "Do you want tea?")), true);
});

test("a real Claude dialog still blocks the model picker", () => {
  assert.equal(
    modelPromptReady("claude", `${screen("")}\n Do you want to proceed?`),
    false,
  );
  for (const footer of ["Esc to cancel · Tab to amend", "auto mode on"])
    assert.equal(
      modelPromptReady(
        "claude",
        `${rule}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n ${footer}`,
      ),
      false,
      footer,
    );
  assert.equal(
    modelPromptReady(
      "claude",
      `Do you want to proceed?\n${rule}\n❯ 1. Yes\n  2. No\n${rule}\n auto mode on`,
    ),
    false,
  );
});

test("Claude 2.1.352 names a changed model by alias and id", () => {
  for (const [line, expected] of [
    ["∷ Model set to sonnet (claude-sonnet-5-5) for this session only", "Sonnet 5.5"],
    [
      "∷ Model set to sonnet\n  (claude-sonnet-5-5) for this session\n  only",
      "Sonnet 5.5",
    ],
    ["∷ Model set to opus (claude-opus-5-5[1m])", "Opus 5.5 (1M context)"],
    ["∷ Model set to haiku (claude-haiku-4-5-20251001)", "Haiku 4.5"],
  ])
    assert.equal(currentModel("claude", screen(line)), expected, line);
});

test("a clipped row with another notice is no model name", () => {
  for (const line of [
    "Set model to Fabl… · ✔ Update installed · /restart",
    "Current model: Fable 5.2 · ✔ Update installed",
  ])
    assert.equal(currentModel("claude", screen(line)), null, line);
});

test("the 2.1.352 picker with its lowercase footer is read at phone width", async () => {
  const raw = await readFile(
    new URL("../fixtures/models/claude-2.1.352-model-46.ansi", import.meta.url),
    "utf8",
  );
  const menu = parseModelPicker("claude", raw);
  assert.equal(menu.currentModel, "Fable 5.2");
  assert.equal(menu.options.length, 5);
  assert.equal(menu.selectKey, "s");
  assert.equal(modelPromptReady("claude", raw), false);
});
