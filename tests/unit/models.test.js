import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {
  parseModelPicker,
  currentModel,
  modelPromptReady,
  ModelController,
} from "../../server/features/models/model-controller.js";
const fixture = async (name) =>
  fs.readFile(new URL(`../fixtures/models/${name}`, import.meta.url), "utf8");
const CLAUDE_MENU = "claude-2.1.337-model.ansi";
const menuFixture = (tool) =>
  fixture(tool === "claude" ? CLAUDE_MENU : `${tool}-model.ansi`);
// Claude Code 2.1.337 lists "More models" below the current model: opening moves
// to it to expand it, and the doubled terminal ignores those arrows.
const moreModelsProbe = (tool) =>
  tool === "claude" ? [["Down", "Down", "Down", "Down"]] : [];
test("Codex 0.160 pickers with short key-hint footers are recognized", async () => {
  const select = parseModelPicker("codex", await fixture("codex-0160-model-select.ansi"));
  assert.equal(select?.kind, "model");
  assert.equal(select.selected, "0");
  assert.equal(select.currentModel, "Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M");
  assert.equal(select.selectKey, "Enter");
  const single = parseModelPicker(
    "codex",
    await fixture("codex-0160-model-session.ansi"),
  );
  assert.equal(single?.kind, "model");
  assert.equal(single.options.length, 1);
  assert.equal(single.selectKey, "Enter");
  const effort = parseModelPicker("codex", await fixture("codex-0160-effort.ansi"));
  assert.equal(effort?.kind, "effort");
  assert.deepEqual(
    effort.options.map((o) => o.label),
    ["Low", "Medium (default)", "High"],
  );
  assert.equal(effort.selected, "1");
  assert.equal(effort.selectKey, "Enter");
  const quoted = await fixture("codex-0160-effort.ansi");
  assert.equal(
    parseModelPicker("codex", quoted.trimEnd() + "\n› Ask Codex\n  model medium"),
    null,
  );
  assert.equal(
    parseModelPicker(
      "codex",
      "Approve command?\n› 1. Yes\n  2. No\nPress enter to confirm",
    ),
    null,
  );
});
test("Codex 0.180.0 lists Max and Ultra behind its More reasoning… row", async () => {
  // A model without Ultra and Persistent, and Max as the current level.
  const luna = parseModelPicker("codex", await fixture("codex-0180-effort-luna.ansi"));
  assert.equal(luna?.kind, "effort");
  assert.equal(luna.title, "Select Reasoning Level for GPT-5.6 Luna");
  assert.deepEqual(
    luna.options.map((o) => o.label),
    ["Low", "Medium (default)", "High", "Extra high", "More reasoning…"],
  );
  const max = parseModelPicker("codex", await fixture("codex-0180-effort-max.ansi"));
  assert.equal(max.options.find((o) => o.current)?.label, "More reasoning…");
  assert.equal(max.selected, "5");
  // Enter on the row opens Codex's own "Advanced Reasoning" list, a picker of its own.
  for (const [name, levels, current, selected] of [
    ["codex-0180-advanced.ansi", ["Max", "Ultra"], null, "0"],
    ["codex-0180-advanced-max.ansi", ["Max", "Ultra"], "Max", "0"],
    ["codex-0180-advanced-ultra.ansi", ["Max", "Ultra"], null, "1"],
    ["codex-0180-advanced-luna.ansi", ["Max"], null, "0"],
    // A session started at Max: "enter session · esc back", over a filled background.
    ["codex-0180-advanced-session.ansi", ["Max", "Ultra"], "Ultra", "1"],
  ]) {
    const advanced = parseModelPicker("codex", await fixture(name));
    assert.equal(advanced?.kind, "effort", name);
    assert.equal(advanced.title, "Advanced Reasoning");
    assert.deepEqual(
      advanced.options.map((o) => o.label),
      levels,
      name,
    );
    assert.equal(advanced.options.find((o) => o.current)?.label ?? null, current, name);
    assert.equal(advanced.selected, selected, name);
    assert.equal(advanced.selectKey, "Enter");
    // The list's own rows are no composer footer ("enter default · …").
    assert.equal(currentModel("codex", await fixture(name)), null, name);
  }
  assert.match(await fixture("codex-0180-advanced-session.ansi"), /enter\S* session · /);
  // The same title quoted above the composer is no picker.
  const quoted = await fixture("codex-0180-advanced.ansi");
  assert.equal(
    parseModelPicker("codex", quoted.trimEnd() + "\n› Ask Codex\n  model medium"),
    null,
  );
});
test("Codex 0.180.0's model list of nine reads by its row numbers", async () => {
  const names = [
    "GPT-6.3 Astra",
    "GPT-6.2 Astra",
    "GPT-6.2 Sol",
    "GPT-6.1 Terra",
    "GPT-6.1 Sol",
    "GPT-6 Astra",
    "GPT-6 Sol",
    "GPT-6 Luna",
    "GPT-5.6 Luna",
  ];
  for (const [name, first, selected, current, window] of [
    [
      "codex-0180-models-top.ansi",
      0,
      "0",
      "GPT-6.3 Astra",
      { above: false, below: true },
    ],
    ["codex-0180-models-end.ansi", 1, "8", null, { above: true, below: false }],
    [
      "codex-0180-models-end-current.ansi",
      1,
      "8",
      "GPT-5.6 Luna",
      { above: true, below: false },
    ],
  ]) {
    const menu = parseModelPicker("codex", await fixture(name));
    assert.equal(menu?.kind, "model", name);
    assert.deepEqual(
      menu.options.map((o) => [o.id, o.label]),
      names.slice(first, first + 8).map((label, i) => [String(first + i), label]),
      name,
    );
    assert.equal(menu.selected, selected, name);
    assert.equal(menu.currentModel, current, name);
    assert.deepEqual(menu.window, window, name);
  }
});
test("the chat lists and chooses a Codex model the native list hides", async () => {
  const top = await fixture("codex-0180-models-top.ansi");
  const end = await fixture("codex-0180-models-end.ansi");
  const idle = JSON.parse(await fixture("../tui-input/codex-0180-ultra.json")).idle.raw;
  const { sessions, state, calls } = fakeManager("codex", idle);
  const down = Array(8).fill("Down").join();
  state.onKeys = (keys) => {
    if (keys.join() === "Enter") state.screen = state.screen === idle ? top : idle;
    else if (keys.join() === down && state.screen === top) state.screen = end;
    else if (keys.join() === down.replaceAll("Down", "Up") && state.screen === end)
      state.screen = top;
  };
  const models = new ModelController({ sessions, timeout: 300 });
  const opened = await models.open("one");
  // Down to the hidden ninth row and back to the model that was selected.
  assert.deepEqual(calls.slice(-2), [Array(8).fill("Down"), Array(8).fill("Up")]);
  assert.equal(state.screen, top);
  assert.deepEqual(
    opened.picker.options.map((o) => o.label),
    [
      "GPT-6.3 Astra",
      "GPT-6.2 Astra",
      "GPT-6.2 Sol",
      "GPT-6.1 Terra",
      "GPT-6.1 Sol",
      "GPT-6 Astra",
      "GPT-6 Sol",
      "GPT-6 Luna",
      "GPT-5.6 Luna",
    ],
  );
  assert.equal(opened.picker.selected, "0");
  assert.equal(opened.currentModel, "GPT-6.3 Astra");
  assert.deepEqual((await models.read("one")).picker.options, opened.picker.options);
  calls.length = 0;
  await models.select("one", { token: opened.picker.token, optionId: "8" });
  assert.deepEqual(calls, [Array(8).fill("Down"), ["Enter"]]);
  // Opened on the last row, the walk goes up for the hidden first one.
  state.screen = end;
  calls.length = 0;
  const scrolled = await models.open("one");
  assert.deepEqual(calls, [Array(8).fill("Up"), Array(8).fill("Down")]);
  assert.equal(scrolled.picker.options.length, 9);
  assert.equal(scrolled.picker.selected, "8");
  // A list whose rows do not move is left as it is shown.
  state.onKeys = null;
  state.screen = top;
  models.remove("one");
  const stuck = await models.open("one");
  assert.equal(stuck.picker.options.length, 8);
});
const twelveModels = [
  "GPT-6.3 Astra",
  "GPT-6.2 Sol",
  "GPT-6.2 Astra",
  "GPT-6.1 Terra",
  "GPT-6.1 Sol",
  "GPT-6 Astra",
  "GPT-6 Sol",
  "GPT-6 Luna",
  "GPT-5.6 Sol",
  "GPT-5.6 Terra",
  "GPT-5.6 Luna",
  "GPT-5.5",
];
const withoutStyles = (raw) => raw.replace(/\x1b\[[0-9;]*m/g, "");
test("Codex's model rows without a number count on from the ninth", async () => {
  for (const [name, first, selected, current, below] of [
    ["top", 0, 0, "GPT-6.3 Astra", true],
    ["9", 1, 8, null, true],
    ["10", 2, 9, null, true],
    ["11", 3, 10, null, true],
    ["12", 4, 11, null, false],
    ["7", 4, 6, null, false],
    ["current", 2, 9, "GPT-5.6 Terra", true],
    ["narrow", 3, 10, null, true],
  ]) {
    const raw = await fixture(`codex-0180-models12-${name}.ansi`);
    const menu = parseModelPicker("codex", raw);
    const shown = twelveModels.slice(first, first + 8);
    assert.deepEqual(
      menu?.options.map((o) => [o.id, o.label]),
      shown.map((label, i) => [String(first + i), label]),
      name,
    );
    assert.equal(menu.selected, String(selected), name);
    assert.equal(menu.currentModel, current, name);
    assert.deepEqual(menu.window, { above: first > 0, below }, name);
    assert.equal(currentModel("codex", raw), null, name);
    assert.equal(modelPromptReady("codex", raw), false, name);
  }
  const levels = await fixture("codex-0180-models12-effort.ansi");
  const effort = parseModelPicker("codex", levels);
  assert.equal(effort.title, "Select Reasoning Level for GPT-5.6 Terra");
  assert.equal(effort.options.length, 5);
  // Where no row has a number, nothing tells which rows these are.
  const lost = await fixture("codex-0180-models22-18.ansi");
  assert.equal(parseModelPicker("codex", lost), null);
});
test("other indented text is no row of a Codex model list", async () => {
  const raw = withoutStyles(await fixture("codex-0180-models12-7.ansi"));
  const labels = (text) => parseModelPicker("codex", text)?.options.map((o) => o.label);
  const blank = /^ {6}GPT-5\.6 Terra.*\n/m;
  assert.match(raw, blank);
  assert.deepEqual(labels(raw), twelveModels.slice(4));
  // At another column, after a gap, or below a row before the ninth.
  for (const text of ["    a note\n", "       a note\n", "\n      a note\n"])
    assert.deepEqual(
      labels(raw.replace(/^ {6}GPT-5.*\n/gm, "").replace(/^( {2}9\..*\n)/m, `$1${text}`)),
      twelveModels.slice(4, 9),
      JSON.stringify(text),
    );
  assert.deepEqual(
    labels(raw.replace(/^( {2}8\..*\n)/m, "$1      a note\n")),
    twelveModels.slice(4),
  );
  // A list quoted above the composer is no picker.
  assert.equal(labels(`${raw.trimEnd()}\n› Ask Codex\n  GPT-6 Luna low · ~`), undefined);
});
/** Codex's `/model` screen for `names`, the row `selected` in a part from `first` on. */
function codexList(names, { selected, first }) {
  const width = Math.max(...names.map((name) => name.length)) + 2;
  const rows = names.slice(first, first + 8).map((name, i) => {
    const row = first + i;
    const number = row < 9 ? `${row + 1}. ` : "    ";
    return `${row === selected ? "›" : " "} ${number}${name.padEnd(width)}Model ${row}`;
  });
  const below = first + 8 < names.length;
  return [
    "  Select Model and Effort",
    "",
    ...(first ? ["↑"] : []),
    ...rows,
    ...(below ? ["↓"] : []),
    "",
    "  enter select · esc back",
  ].join("\n");
}
/** A Codex that opens, moves through and leaves the list of `names`. */
async function listingCodex(names) {
  const idle = JSON.parse(await fixture("../tui-input/codex-0180-ultra.json")).idle.raw;
  const effort = await fixture("codex-0180-models12-effort.ansi");
  const fake = fakeManager("codex", idle);
  const at = { selected: 0, first: 0 };
  fake.state.onKeys = (keys) => {
    if (keys[0] === "Enter" && fake.state.screen !== idle) {
      fake.state.screen = effort;
      return;
    }
    for (const key of keys) {
      if (key === "Enter") continue;
      at.selected += key === "Down" ? 1 : -1;
      at.first = Math.min(Math.max(at.first, at.selected - 7), at.selected);
    }
    fake.state.screen = codexList(names, at);
  };
  return { ...fake, at, models: new ModelController({ sessions: fake.sessions }) };
}
test("the chat lists and chooses Codex models from the tenth row on", async () => {
  // The list drawn here is the captured one.
  const rows = (raw) =>
    withoutStyles(raw)
      .split("\n")
      .filter((line) => /^[› ] (?:\d\. | {4})\S/.test(line))
      .map((line) => line.slice(0, 20).trimEnd());
  for (const [name, at] of [
    ["10", { selected: 9, first: 2 }],
    ["12", { selected: 11, first: 4 }],
    ["7", { selected: 6, first: 4 }],
  ]) {
    const captured = rows(await fixture(`codex-0180-models12-${name}.ansi`));
    assert.equal(captured.length, 8);
    assert.deepEqual(rows(codexList(twelveModels, at)), captured, name);
  }

  const { models, calls, at } = await listingCodex(twelveModels);
  const opened = await models.open("one");
  assert.deepEqual(
    opened.picker.options.map((o) => o.label),
    twelveModels,
  );
  assert.equal(opened.picker.selected, "0");
  assert.equal(at.selected, 0);
  calls.length = 0;
  const chosen = await models.select("one", {
    token: opened.picker.token,
    optionId: "10",
  });
  assert.deepEqual(calls, [Array(10).fill("Down"), ["Enter"]]);
  assert.equal(at.selected, 10);
  assert.equal(chosen.picker.kind, "effort");
});
test("a longer Codex list is offered up to the last part that shows where it lies", async () => {
  const names = Array.from({ length: 22 }, (_, i) => `Fixture ${i + 1}`);
  const last = parseModelPicker("codex", await fixture("codex-0180-models22-16.ansi"));
  assert.deepEqual(
    last.options.map((o) => o.label),
    names.slice(8, 16),
  );
  assert.deepEqual(last.window, { above: true, below: true, last: true });

  const { models, at } = await listingCodex(names);
  const opened = await models.open("one");
  assert.deepEqual(
    opened.picker.options.map((o) => o.label),
    names.slice(0, 16),
  );
  assert.equal(at.selected, 0);
  await models.select("one", { token: opened.picker.token, optionId: "15" });
  assert.equal(at.selected, 15);
});
test("Codex 0.180.0 lists Persistent among GPT-6.3 Astra's reasoning levels", async () => {
  const select = parseModelPicker("codex", await fixture("codex-0180-model-select.ansi"));
  assert.equal(select?.kind, "model");
  assert.equal(select.currentModel, "GPT-6.3 Astra");
  assert.deepEqual(
    select.options.slice(0, 3).map((o) => o.label),
    ["GPT-6.3 Astra", "GPT-6.2 Sol", "GPT-6.2 Astra"],
  );
  const levels = [
    "Low (default)",
    "Medium",
    "High",
    "Extra high",
    "Persistent",
    "More reasoning…",
  ];
  for (const [name, selected, current] of [
    ["codex-0180-effort.ansi", "0", null],
    ["codex-0180-effort-persistent.ansi", "4", null],
    ["codex-0180-effort-current-persistent.ansi", "4", "Persistent"],
    ["codex-0180-effort-more.ansi", "5", null],
  ]) {
    const effort = parseModelPicker("codex", await fixture(name));
    assert.equal(effort?.kind, "effort", name);
    assert.equal(effort.title, "Select Reasoning Level for GPT-6.3 Astra");
    assert.deepEqual(
      effort.options.map((o) => o.label),
      levels,
      name,
    );
    assert.equal(effort.selected, selected, name);
    assert.equal(effort.options.find((o) => o.current)?.label ?? null, current, name);
    assert.equal(effort.selectKey, "Enter");
  }
  const persistent = parseModelPicker("codex", await fixture("codex-0180-effort.ansi"))
    .options[4];
  assert.equal(persistent.description, "Keep working on long-running tasks");
});
test("choosing More reasoning… in the chat shows the advanced levels", async () => {
  const { sessions, state, calls } = fakeManager(
    "codex",
    await fixture("codex-0180-effort.ansi"),
  );
  const focused = await fixture("codex-0180-effort-more.ansi");
  const advanced = await fixture("codex-0180-advanced.ansi");
  const ultra = await fixture("codex-0180-advanced-ultra.ansi");
  const applied = "• Model changed to gpt-6.3-astra ultra for this conversation\n› x\n";
  state.onKeys = (keys) => {
    if (keys.join() === "Down,Down,Down,Down,Down") state.screen = focused;
    else if (keys.join() === "Enter")
      state.screen = state.screen === focused ? advanced : applied;
    else if (keys.join() === "Down") state.screen = ultra;
  };
  const models = new ModelController({ sessions, timeout: 300 });
  const opened = await models.read("one");
  const result = await models.select("one", {
    token: opened.picker.token,
    optionId: "5",
  });
  assert.deepEqual(calls, [Array(5).fill("Down"), ["Enter"]]);
  assert.equal(result.picker?.title, "Advanced Reasoning");
  assert.deepEqual(
    result.picker.options.map((o) => o.label),
    ["Max", "Ultra"],
  );
  assert.equal(result.notice, null);
  // Ultra applies to this conversation only: its footer reads "enter apply".
  assert.equal(parseModelPicker("codex", ultra)?.selected, "1");
  const chosen = await models.select("one", {
    token: result.picker.token,
    optionId: "1",
  });
  assert.deepEqual(calls.slice(2), [["Down"], ["Enter"]]);
  assert.equal(chosen.picker, null);
});
test("Codex 0.160 composer with a shortcut hint below the model line is ready", async () => {
  for (const name of ["codex-0160-composer.ansi", "codex-0160-composer-agents.ansi"]) {
    const raw = await fixture(name);
    assert.equal(
      currentModel("codex", raw),
      "Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M medium",
    );
    assert.equal(modelPromptReady("codex", raw), true);
    const draft = raw.replace(/Ask Codex to do anything/, "\x1b[0mreal draft");
    assert.equal(modelPromptReady("codex", draft), false);
  }
});
test("Codex model readiness refuses drafts and disabled input but allows a running task", () => {
  assert.equal(
    modelPromptReady(
      "codex",
      "OpenAI Codex\n› \x1b[2mExplain this codebase\x1b[0m\n  ? for shortcuts",
    ),
    true,
  );
  for (const screen of [
    "OpenAI Codex\n› delete everything\n? for shortcuts",
    "OpenAI Codex\n› \x1b[2mInput disabled.\x1b[0m\n? for shortcuts",
  ])
    assert.equal(modelPromptReady("codex", screen), false);
});
test("Claude Code 2.1.322's header and /model receipt name the model alone", () => {
  const header =
    " ▐▛███▛█   Claude Code v2.1.322\n▝▜██████▀  Fable 5.2 · Claude Max\n ▝▝   ▝▝   /fixture";
  assert.equal(currentModel("claude", header), "Fable 5.2");
  assert.equal(
    currentModel(
      "claude",
      header.replace("Fable 5.2 · Claude Max", "Haiku 5.5 · API Usage Billing"),
    ),
    "Haiku 5.5",
  );
  // The header has scrolled away: the last receipt is read.
  for (const [receipt, model] of [
    ["Set model to Sonnet 5.5 and saved as your default for new sessions", "Sonnet 5.5"],
    ["Set model to Fable 5.2 and saved as your default for new sessions", "Fable 5.2"],
    ["Set model to Sonnet 5.5 for this session only", "Sonnet 5.5"],
    ["Set model to Opus 5.5 with high effort", "Opus 5.5"],
  ])
    assert.equal(currentModel("claude", `❯ /model x\n  ⎿  ${receipt}\n❯ `), model);
});
test("Claude live header takes precedence over old receipts after shortcut switching", () => {
  assert.equal(
    currentModel(
      "claude",
      "Opus 5 · API Usage Billing\n  ⎿ Set model to Sonnet 5 for this session only",
    ),
    "Opus 5",
  );
  assert.equal(
    currentModel("codex", "Switched to Plan mode\nSwitched to branch main"),
    null,
  );
});
function fakeManager(tool, screen) {
  const calls = [];
  const state = { screen };
  const sessions = {
    control: async (id, fn) =>
      fn({
        session: { id, tool, status: "running" },
        screen: async () => state.screen,
        keys: async (keys) => {
          calls.push(keys);
          state.onKeys?.(keys);
        },
        type: async (value) => calls.push(["text", value]),
      }),
  };
  return { sessions, state, calls };
}
test("a narrow Claude picker opens, switches and cancels through chat without changing the default", async () => {
  const menu = (await fixture("claude-2.1.337-model-50.ansi")).replace(
    /\x1b\[[0-9;?]*[A-Za-z]/g,
    "",
  );
  const idle = "Claude Code\nOpus 5.5 · API Usage Billing\n❯ draft\n? for shortcuts";
  const { sessions, state, calls } = fakeManager("claude", idle);
  state.onKeys = (keys) => {
    if (keys.join() === "M-p") state.screen = menu;
    if (keys.join() === "Down,Down,Down")
      state.screen = menu
        .replace("    5.  Haiku", "  ❯ 5.  Haiku")
        .replace("  ❯ 2.", "    2.");
    if (keys.join() === "s") state.screen = idle.replace("Opus 5.5", "Haiku 5.5");
    if (keys.join() === "Escape") state.screen = idle;
  };
  const models = new ModelController({ sessions, timeout: 300 });
  const opened = await models.open("one");
  assert.ok(opened.picker);
  assert.throws(() => models.guardInput("one", { tool: "claude" }, state.screen), {
    status: 409,
  });
  const selected = await models.select("one", {
    token: opened.picker.token,
    optionId: "4",
  });
  assert.equal(selected.currentModel, "Haiku 5.5");
  assert.equal(selected.pending, false);
  assert.equal(selected.picker, null);
  assert.doesNotThrow(() => models.guardInput("one", { tool: "claude" }, state.screen));
  const reopened = await models.open("one");
  const cancelled = await models.cancel("one", { token: reopened.picker.token });
  assert.equal(cancelled.pending, false);
  assert.deepEqual(calls, [
    ["M-p"],
    ...moreModelsProbe("claude"),
    ["Down", "Down", "Down"],
    ["s"],
    ["M-p"],
    ...moreModelsProbe("claude"),
    ["Escape"],
  ]);
});
test("Claude selection refuses default-only confirmation and keeps input blocked", async () => {
  const raw = (await fixture(CLAUDE_MENU)).replace("s to use this session only · ", "");
  assert.equal(parseModelPicker("claude", raw), null);
  assert.equal(modelPromptReady("claude", raw), false);
  const { sessions, calls } = fakeManager("claude", raw);
  const models = new ModelController({ sessions });
  assert.equal((await models.read("one")).pending, true);
  assert.throws(
    () => new ModelController({ sessions }).guardInput("one", { tool: "claude" }, raw),
    { status: 409 },
  );
  await assert.rejects(models.open("one"), { status: 409 });
  assert.deepEqual(calls, []);
});
test("Claude confirmation follows the current footer and rejects tokens from another action", async () => {
  const raw = await fixture(CLAUDE_MENU);
  const confirm = raw.replace(
    "s to use this session only · Enter to save",
    "Enter to confirm",
  );
  const { sessions, state, calls } = fakeManager("claude", raw);
  const models = new ModelController({ sessions, timeout: 100 });
  const opened = await models.read("one");
  state.screen = "An old menu said: s to use this session only\n" + confirm;
  const current = await models.read("one");
  assert.equal(parseModelPicker("claude", state.screen).selectKey, "Enter");
  await assert.rejects(
    models.select("one", { token: opened.picker.token, optionId: "1" }),
    { status: 409 },
  );
  assert.deepEqual(calls, []);
  state.onKeys = () => {
    state.screen = "Claude Code\n❯\n? for shortcuts";
  };
  const selected = await models.select("one", {
    token: current.picker.token,
    optionId: "1",
  });
  assert.equal(selected.pending, false);
  assert.deepEqual(calls, [["Enter"]]);
});
test("stale menu tokens cannot send keys to another native screen", async () => {
  const { sessions, state, calls } = fakeManager("claude", await fixture(CLAUDE_MENU));
  const models = new ModelController({ sessions });
  const initial = await models.read("one");
  state.screen = "Do you approve this command?";
  await assert.rejects(
    models.select("one", { token: initial.picker.token, optionId: "1" }),
    /geändert|erneut/,
  );
  assert.deepEqual(calls, []);
});
test("selection is acknowledged by native state and never confirms an unexpected dialog", async () => {
  const { sessions, state, calls } = fakeManager("claude", await fixture(CLAUDE_MENU));
  const models = new ModelController({ sessions, timeout: 100 });
  const initial = await models.read("one");
  state.onKeys = () => {
    state.screen = "Usage credits confirmation\nContinue?";
  };
  const result = await models.select("one", {
    token: initial.picker.token,
    optionId: "1",
  });
  assert.deepEqual(calls, [["s"]]);
  assert.equal(result.pending, true);
  assert.equal(result.currentSource, "confirmed");
  assert.match(result.notice, /Terminal/);
});
test("opening uses draft-preserving native shortcuts, and never sends unknown inline model commands", async () => {
  for (const [tool, expected] of [["claude", ["M-p"]]]) {
    const menu = await menuFixture(tool);
    const { sessions, state, calls } = fakeManager(
      tool,
      tool === "claude" ? "Claude Code\n❯ draft\n? for shortcuts" : "",
    );
    state.onKeys = () => {
      state.screen = menu;
    };
    const models = new ModelController({ sessions, timeout: 100 });
    const result = await models.open("one");
    assert.ok(result.picker);
    assert.deepEqual(calls, [expected, ...moreModelsProbe(tool)]);
  }
  const { sessions, calls } = fakeManager(
    "codex",
    "OpenAI Codex\n› existing draft\n? for shortcuts",
  );
  await assert.rejects(new ModelController({ sessions }).open("one"), /Terminal/);
  assert.deepEqual(calls, []);
});

test("open waits for delayed native rendering instead of returning the unchanged composer", async () => {
  const menu = await fixture(CLAUDE_MENU);
  const { sessions, state } = fakeManager(
    "claude",
    "Claude Code\n❯ draft\n? for shortcuts",
  );
  state.onKeys = () =>
    setTimeout(() => {
      state.screen = menu;
    }, 120);
  const result = await new ModelController({ sessions, timeout: 600 }).open("one");
  assert.ok(result.picker);
  assert.equal(result.pending, true);
});
test("input guard rejects native model menus even after a server restart", async () => {
  const model = new ModelController({ sessions: {} });
  assert.throws(
    () =>
      model.guardInput(
        "one",
        { tool: "codex" },
        "Select Model\n› 1. gpt-test (current)\nenter select · esc back",
      ),
    /Modellauswahl/,
  );
  assert.doesNotThrow(() =>
    model.guardInput("two", { tool: "claude" }, "Claude Code\n❯ draft\n? for shortcuts"),
  );
});

test("a quoted model menu above the native composer cannot be mistaken for an active picker", async () => {
  const quoted = await fixture("codex-0160-model-select.ansi");
  assert.equal(
    parseModelPicker(
      "codex",
      quoted + "\n› \x1b[2mAsk Codex to do anything\x1b[0m\n  gpt-6-astra default",
    ),
    null,
  );
  const claude = await fixture(CLAUDE_MENU);
  assert.equal(parseModelPicker("claude", claude + "\n❯ \n  ? for shortcuts"), null);
});

test("Codex readiness accepts trimmed empty prompts and ignores old tool status text", () => {
  assert.equal(modelPromptReady("codex", "Answer complete.\n›\n? for shortcuts"), true);
  const oldOutput = "Tool log: esc to interrupt, waiting for approval, Enter to confirm";
  assert.equal(
    modelPromptReady(
      "codex",
      `${oldOutput}\n\nAnswer complete.\n› \x1b[2mAsk anything\x1b[0m\n? for shortcuts`,
    ),
    true,
  );
  for (const screen of [
    "Answer complete.\n› actual draft\n? for shortcuts",
    "Answer complete.\n›\nDo you approve? Enter to confirm\n? for shortcuts",
    "Viewing sub-agent\n›\n? for shortcuts",
  ])
    assert.equal(modelPromptReady("codex", screen), false);
});

test("Codex ready prompt tolerates terminal padding while a stale prompt above a dialog does not", () => {
  assert.equal(
    modelPromptReady(
      "codex",
      "Answer complete.\n›\n? for shortcuts" + "\n\x1b[0m   ".repeat(20),
    ),
    true,
  );
  assert.equal(
    modelPromptReady("codex", "›\n? for shortcuts\n" + "dialog option\n".repeat(12)),
    false,
  );
});

test("Codex model switching opens and completes while the task keeps running", async () => {
  const busy = "• Working (12s • esc to interrupt)\n\n›\n? for shortcuts";
  const menu = await fixture("codex-0160-model-select.ansi");
  const { sessions, state, calls } = fakeManager("codex", busy);
  state.onKeys = () => {
    state.screen = menu;
  };
  const models = new ModelController({ sessions, timeout: 100 });
  const opened = await models.open("one");
  assert.ok(opened.picker);
  assert.deepEqual(calls, [["text", "/model"], ["Enter"]]);
  state.onKeys = () => {
    state.screen = busy;
  };
  const selected = await models.select("one", {
    token: opened.picker.token,
    optionId: opened.picker.selected,
  });
  assert.equal(selected.pending, false);
  assert.equal(selected.picker, null);
  assert.deepEqual(calls.at(-1), ["Enter"]);
  assert.doesNotThrow(() => models.guardInput("one", { tool: "codex" }, busy));
});

test("Codex model opening protects multiline drafts starting with a blank line", async () => {
  const screen =
    "• Working (12s • esc to interrupt)\n\n›\n  existing multiline draft\n? for shortcuts";
  assert.equal(modelPromptReady("codex", screen), false);
  const { sessions, calls } = fakeManager("codex", screen);
  await assert.rejects(new ModelController({ sessions }).open("one"), { status: 409 });
  assert.deepEqual(calls, []);
  assert.equal(
    modelPromptReady("codex", "› \x1b[2mA wrapped\nplaceholder\x1b[0m\n? for shortcuts"),
    true,
  );
});

for (const [tool, busy, shortcut, confirmation] of [
  [
    "claude",
    "Claude Code\n✻ Working… (12s · esc to interrupt)\n────────────\n❯ existing draft\n────────────\nbypass permissions on (shift+tab to cycle)",
    ["M-p"],
    "s",
  ],
])
  test(`${tool} can switch model during a running task using its draft-preserving shortcut`, async () => {
    const menu = await menuFixture(tool);
    const { sessions, state, calls } = fakeManager(tool, busy);
    state.onKeys = () => {
      state.screen = menu;
    };
    const models = new ModelController({ sessions, timeout: 100 });
    const opened = await models.open("one");
    assert.ok(opened.picker);
    assert.deepEqual(calls, [shortcut, ...moreModelsProbe(tool)]);
    state.onKeys = () => {
      state.screen = busy;
    };
    const selected = await models.select("one", {
      token: opened.picker.token,
      optionId: opened.picker.selected,
    });
    assert.equal(selected.pending, false);
    assert.deepEqual(calls, [shortcut, ...moreModelsProbe(tool), [confirmation]]);
  });

test("Claude skip-permissions footer alone still marks the composer ready for /model", () => {
  const screen =
    "Answer complete.\n\n────────────────────────\n❯ \n────────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)";
  assert.equal(modelPromptReady("claude", screen), true);
  assert.equal(
    modelPromptReady(
      "claude",
      `${screen.replace("Answer complete.", "")}\nDo you want to proceed?`,
    ),
    false,
  );
});
