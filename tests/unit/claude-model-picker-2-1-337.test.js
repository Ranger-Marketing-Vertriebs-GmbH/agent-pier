import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {
  parseModelPicker,
  currentModel,
  modelPromptReady,
  ModelController,
} from "../../server/features/models/model-controller.js";
import { unsupportedModelPicker } from "../../server/features/models/model-parser.js";

// Claude Code 2.1.337's /model: full model names as labels with a description
// column, a "▸ More models" expander, an effort row and a footer that starts with
// "↑/↓ to navigate". All screens are captures of the real CLI (see the README).
const fixture = async (name) =>
  fs.readFile(new URL(`../fixtures/models/${name}`, import.meta.url), "utf8");
const plainText = (raw) => raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

/** Moves the native focus marker to the row numbered `n`, or to "More models". */
function focus(screen, n) {
  return plainText(screen)
    .split("\n")
    .map((line) => {
      const row = /^  (?:❯| ) (\d+\.|[▸▾])(.*)$/.exec(line);
      if (!row) return line;
      const target = n === "more" ? /^[▸▾]$/.test(row[1]) : row[1] === `${n}.`;
      return `  ${target ? "❯" : " "} ${row[1]}${row[2]}`;
    })
    .join("\n");
}

test("Claude 2.1.337's captured /model screen lists its models", async () => {
  const raw = await fixture("claude-2.1.337-model.ansi");
  const menu = parseModelPicker("claude", raw);
  assert.ok(menu, "the redrawn picker must be recognised");
  assert.deepEqual(
    menu.options.map((option) => [option.label, option.position]),
    [
      ["Default (recommended)", 0],
      ["Opus 5.5", 1],
      ["Fable 5.2", 2],
      ["Sonnet 5.5", 3],
      ["Haiku 5.5", 4],
    ],
  );
  assert.equal(
    menu.options[0].description,
    "Opus 5.5 · Best for everyday, complex tasks",
  );
  assert.equal(menu.selected, "1");
  assert.equal(menu.currentModel, "Opus 5.5");
  assert.equal(menu.selectKey, "s", "a pick in chat must not become the default");
  assert.equal(modelPromptReady("claude", raw), false);
  assert.equal(unsupportedModelPicker("claude", raw), false);
  assert.equal(currentModel("claude", raw), "Opus 5.5");
});

test("Claude 2.1.337's picker reads at 50 columns with wrapped descriptions", async () => {
  const raw = await fixture("claude-2.1.337-model-50.ansi");
  const menu = parseModelPicker("claude", raw);
  assert.ok(menu);
  assert.deepEqual(
    menu.options.map((option) => option.label),
    ["Default (recommended)", "Opus 5.5", "Fable 5.2", "Sonnet 5.5", "Haiku 5.5"],
  );
  assert.equal(menu.selected, "1");
  assert.equal(menu.currentModel, "Opus 5.5");
  assert.equal(menu.selectKey, "s");
  assert.equal(menu.options[1].description, "For complex work and everyday tasks");
  assert.equal(modelPromptReady("claude", raw), false);
  // The narrow header puts the plan on a row of its own.
  assert.equal(currentModel("claude", raw), "Opus 5.5");
  // A picker the composer has replaced is no longer open.
  for (const suffix of ["\n❯\n? for shortcuts", "\n\n❯ draft\n? for shortcuts"])
    assert.equal(parseModelPicker("claude", raw + suffix), null);
});

test("a picker that would only save the default stays undriven", async () => {
  const raw = (await fixture("claude-2.1.337-model.ansi")).replace(
    "s to use this session only · ",
    "",
  );
  assert.equal(parseModelPicker("claude", raw), null);
  assert.equal(unsupportedModelPicker("claude", raw), true);
  assert.equal(modelPromptReady("claude", raw), false);
});

test("the More models expander is a navigation stop, not a model", async () => {
  const expanded = parseModelPicker(
    "claude",
    await fixture("claude-2.1.337-more-model.ansi"),
  );
  assert.equal(expanded.selected, "6");
  assert.equal(expanded.currentModel, "Opus 5.5");
  assert.deepEqual(
    expanded.options.map((option) => [option.label, option.position]).slice(4, 8),
    [
      ["Haiku 5.5", 4],
      ["Fable 5.1", 6],
      ["Haiku 4.5", 7],
      ["Sonnet 5", 8],
    ],
  );
  assert.equal(expanded.options.length, 14);
  assert.equal(expanded.options.at(-1).label, "Sonnet 4.6");
  // Focus on the expander itself selects no model: input stays blocked.
  for (const name of [
    "claude-2.1.337-more-focused.ansi",
    "claude-2.1.337-more-expanded.ansi",
  ]) {
    const onExpander = await fixture(name);
    assert.equal(parseModelPicker("claude", onExpander), null);
    assert.equal(modelPromptReady("claude", onExpander), false);
    // Its footer offers no session-only pick, whatever row the screen marks.
    assert.equal(parseModelPicker("claude", focus(onExpander, 2)), null);
  }
});

function fakeClaude(screens) {
  const calls = [];
  const state = { screen: screens.idle };
  const sessions = {
    control: async (id, fn) =>
      fn({
        session: { id, tool: "claude", status: "running" },
        screen: async () => state.screen,
        keys: async (keys) => {
          calls.push(keys);
          state.screen = screens.next(state.screen, keys) ?? state.screen;
        },
        type: async (value) => calls.push(["text", value]),
      }),
  };
  return { sessions, state, calls };
}

test("opening Claude's picker in chat expands More models and selects one of them", async () => {
  const collapsed = await fixture("claude-2.1.337-model.ansi");
  const onExpander = await fixture("claude-2.1.337-more-focused.ansi");
  const expanded = await fixture("claude-2.1.337-more-expanded.ansi");
  const onModel = await fixture("claude-2.1.337-more-model.ansi");
  const idle =
    " ▐▛███▛█   Claude Code v2.1.337\n▝▜██████▀  Opus 5.5 with low effort · Claude Ultra\n" +
    "────\n❯ \n────\n  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents";
  let row = 2;
  let open = false;
  const all = [1, 2, 3, 4, 5, "more", 6, 7, 8, 9, 10, 11, 12, 13, 14];
  const { sessions, calls } = fakeClaude({
    idle,
    next(screen, keys) {
      const key = keys[0];
      if (key === "M-p") return collapsed;
      const positions = open ? all : all.slice(0, 6);
      if (key === "Down" || key === "Up") {
        let at = positions.indexOf(row);
        at += (key === "Down" ? 1 : -1) * keys.length;
        row = positions[at];
      }
      if (key === "Enter" && row === "more") open = true;
      if (key === "s") return idle.replace("Opus 5.5 with", "Sonnet 4.6 with");
      // Focus on the expander hides the effort row and names its action.
      if (row === "more") return open ? expanded : onExpander;
      return focus(open ? onModel : collapsed, row);
    },
  });
  const models = new ModelController({ sessions, timeout: 400 });
  const opened = await models.open("one");
  assert.ok(opened.picker, opened.notice);
  assert.equal(opened.picker.options.length, 14);
  assert.equal(opened.picker.options[13].label, "Sonnet 4.6");
  assert.equal(opened.picker.selected, "1", "focus returns to the current model");
  assert.deepEqual(calls, [
    ["M-p"],
    ["Down", "Down", "Down", "Down"],
    ["Enter"],
    ["Up", "Up", "Up", "Up"],
  ]);
  const selected = await models.select("one", {
    token: opened.picker.token,
    optionId: "13",
  });
  assert.equal(selected.currentModel, "Sonnet 4.6");
  assert.equal(selected.picker, null);
  assert.deepEqual(calls.slice(4), [Array(13).fill("Down"), ["s"]]);
});

test("expansion never presses Enter unless the expander has the focus", async () => {
  const collapsed = await fixture("claude-2.1.337-model.ansi");
  const { sessions, calls } = fakeClaude({
    idle: "Claude Code\nOpus 5.5 · Claude Max\n❯ \n  ⏵⏵ auto mode on (shift+tab to cycle)",
    // The terminal ignores the arrows: focus stays on the current model.
    next: (screen, keys) => (keys[0] === "M-p" ? collapsed : screen),
  });
  const models = new ModelController({ sessions, timeout: 200 });
  const opened = await models.open("one");
  assert.equal(opened.picker.options.length, 5);
  assert.deepEqual(calls, [["M-p"], ["Down", "Down", "Down", "Down"]]);
});
