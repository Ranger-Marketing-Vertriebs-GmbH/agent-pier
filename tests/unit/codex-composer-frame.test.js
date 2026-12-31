import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { inspectChatComposer } from "../../server/features/sessions/session-chat-input.js";
import { parseSessionActivity } from "../../server/features/sessions/session-activity.js";
import { nativePromptState } from "../../server/features/sessions/native-prompt.js";
import {
  inputHash,
  nativeInputQueue,
} from "../../server/features/chat/native-input-queue.js";
import {
  currentModel,
  modelPromptReady,
} from "../../server/features/models/model-parser.js";

// Codex 0.174 draws a gray rule above and below its composer while it cannot tell
// the terminal's background, as in a tmux pane no client has attached to.
const { snapshots, palette, multiline } = JSON.parse(
  fs.readFileSync(
    new URL("../fixtures/tui-input/codex-0175-bordered.json", import.meta.url),
  ),
);
const filled = JSON.parse(
  fs.readFileSync(
    new URL("../fixtures/tui-input/codex-0180-filled.json", import.meta.url),
  ),
);
const empty = { state: "empty", text: "" };

// With a known terminal background Codex fills its composer rows instead (screens of
// Codex 0.180.0 with a ChatGPT login, in truecolor and in 256 colors).
test("the filled Codex composer reads like the plain one", () => {
  for (const [name, model] of [
    ["idle", "GPT-6.3 Astra max"],
    ["after", "GPT-6.3 Astra max"],
    ["ultraIdle", "GPT-6.3 Astra ultra"],
    ["palette", "GPT-6.3 Astra low"],
    ["paletteUltra", "GPT-6.3 Astra ultra"],
    ["paletteMax", "GPT-6.3 Astra max"],
  ]) {
    const frame = filled[name];
    assert.match(frame.raw, /\x1b\[48;[25];/, name);
    assert.deepEqual(inspectChatComposer("codex", frame.raw, frame.pane), empty, name);
    assert.equal(nativePromptState("codex", frame).state, "empty", name);
    assert.equal(modelPromptReady("codex", frame.raw), true, name);
    assert.equal(currentModel("codex", frame.raw), model, name);
    assert.equal(parseSessionActivity("codex", frame.raw).state, "idle", name);
  }
  for (const [name, model] of [
    ["draft", "GPT-6.3 Astra max"],
    ["ultraDraft", "GPT-6.3 Astra ultra"],
    ["paletteUltraDraft", "GPT-6.3 Astra ultra"],
  ]) {
    const frame = filled[name];
    assert.deepEqual(
      inspectChatComposer("codex", frame.raw, frame.pane),
      { state: "text", text: "hello draft" },
      name,
    );
    assert.equal(modelPromptReady("codex", frame.raw), false, name);
    assert.equal(currentModel("codex", frame.raw), model, name);
    assert.equal(parseSessionActivity("codex", frame.raw).state, "idle", name);
  }
  assert.deepEqual(nativePromptState("codex", filled.multiline), {
    state: "draft",
    rows: ["a", "b"],
  });
  // The Ultra » and the orange Max ›, in truecolor and as palette colors.
  assert.match(filled.ultraIdle.raw, /\x1b\[38;2;186;130;255m»\x1b\[0m\x1b\[48;2;/);
  assert.match(filled.paletteUltra.raw, /\x1b\[38;5;141m»\x1b\[0m\x1b\[48;5;/);
  assert.match(filled.paletteMax.raw, /\x1b\[38;5;215m›\x1b\[0m\x1b\[48;5;/);
});

test("a turn above the filled composer reads as working", () => {
  for (const [name, composer] of [
    ["busy", empty],
    ["busyDraft", { state: "text", text: "AP_PROBE_SECOND" }],
    ["held", empty],
  ]) {
    const frame = filled[name];
    assert.equal(parseSessionActivity("codex", frame.raw).state, "working", name);
    assert.deepEqual(inspectChatComposer("codex", frame.raw, frame.pane), composer, name);
    assert.equal(currentModel("codex", frame.raw), "GPT-6.3 Astra max", name);
  }
  assert.match(filled.held.raw, /Queued follow-up inputs\n.*↳ .*AP_PROBE_SECOND/);
});

test("the bordered Codex composer reads like the plain one", () => {
  // The probe's first frame, before Codex names a model in its footer, stays unread.
  const { idle, ...named } = snapshots;
  assert.equal(inspectChatComposer("codex", idle.raw, idle.pane).state, "unknown");
  for (const [name, frame] of Object.entries({ ...named, palette })) {
    assert.match(frame.raw, /m─{36,}\n/, name);
    assert.deepEqual(inspectChatComposer("codex", frame.raw, frame.pane), empty, name);
    assert.equal(nativePromptState("codex", frame).state, "empty", name);
    assert.equal(modelPromptReady("codex", frame.raw), true, name);
  }
  for (const name of ["busy", "queued", "draft"])
    assert.equal(currentModel("codex", snapshots[name].raw), "probe", name);
  assert.equal(currentModel("codex", palette.raw), "Probe");
});

// tmux 3.3 (Debian 12) names the default colors again after every reset; 3.4 does not.
test("the composer reads the same from a tmux that repeats the default colors", () => {
  const { busy, queued, draft } = snapshots;
  for (const [name, frame] of Object.entries({ busy, queued, draft, palette })) {
    const raw = frame.raw.replaceAll("\x1b[0m", "\x1b[0m\x1b[39m\x1b[49m");
    assert.notEqual(raw, frame.raw, name);
    assert.deepEqual(inspectChatComposer("codex", raw, frame.pane), empty, name);
    assert.equal(modelPromptReady("codex", raw), true, name);
    assert.equal(currentModel("codex", raw), currentModel("codex", frame.raw), name);
    assert.deepEqual(
      nativeInputQueue("codex", raw, frame.pane),
      nativeInputQueue("codex", frame.raw, frame.pane),
      name,
    );
    const { state } = parseSessionActivity("codex", frame.raw);
    assert.equal(parseSessionActivity("codex", raw).state, state, name);
  }
});

test("activity and queued messages read above the composer's upper rule", () => {
  assert.equal(parseSessionActivity("codex", snapshots.idle.raw).state, "idle");
  assert.equal(parseSessionActivity("codex", snapshots.draft.raw).state, "idle");
  assert.equal(parseSessionActivity("codex", snapshots.busy.raw).state, "working");
  const { raw, pane } = snapshots.queued;
  assert.deepEqual(nativeInputQueue("codex", raw, pane), [inputHash("AP_PROBE_SECOND")]);
  for (const name of ["idle", "busy", "draft"])
    assert.deepEqual(
      nativeInputQueue("codex", snapshots[name].raw, snapshots[name].pane),
      [],
    );
});

// Codex 0.180.0 lists a message it holds for later between its status row and the
// composer: the row above the prompt is then the list, not "Working".
test("a held message above the composer does not hide that Codex is working", () => {
  const held = JSON.parse(
    fs.readFileSync(
      new URL("../fixtures/tui-input/codex-0180-queued.json", import.meta.url),
    ),
  ).snapshots;
  assert.match(held.queued.raw, /Messages to be submitted after next tool call/);
  assert.match(held.queued.raw, /↳ AP_PROBE_SECOND/);
  for (const frame of [held.busy, held.queued, snapshots.queued]) {
    const reading = parseSessionActivity("codex", frame.raw);
    assert.equal(reading.state, "working");
    assert.match(reading.evidence, /^• Working \(\d+s • esc to interrupt\)$/);
  }
  assert.deepEqual(nativeInputQueue("codex", held.queued.raw, held.queued.pane), [
    inputHash("AP_PROBE_SECOND"),
  ]);
  // The list alone, without a status row above it, is no work.
  const rows = held.queued.raw.split("\n");
  const status = rows.findIndex((row) => row.includes("to interrupt)\x1b[0m"));
  assert.match(rows[status], /Working/);
  assert.equal(
    parseSessionActivity("codex", rows.toSpliced(status, 1).join("\n")).state,
    "idle",
  );
  // Text of the transcript that only reads like the list's heading is not skipped.
  const quoted = held.queued.raw.replace("\x1b[2m• \x1b[0mMessages", "• Messages");
  assert.notEqual(quoted, held.queued.raw);
  assert.equal(parseSessionActivity("codex", quoted).state, "idle");
});

test("a draft between the rules is read, also over two rows", () => {
  const typed = palette.raw.replace("\x1b[2mAsk Codex to do anything\x1b[0m", "hello");
  assert.notEqual(typed, palette.raw);
  assert.deepEqual(inspectChatComposer("codex", typed, { ...palette.pane, cursorX: 7 }), {
    state: "text",
    text: "hello",
  });
  assert.equal(modelPromptReady("codex", typed), false);
  assert.deepEqual(nativePromptState("codex", multiline), {
    state: "draft",
    rows: ["a", "b"],
  });
  assert.equal(modelPromptReady("codex", multiline.raw), false);
  assert.equal(currentModel("codex", multiline.raw), "Probe");
});

test("the Ultra prompt reads between the rules too", () => {
  const prompt = "\x1b[1m\x1b[39m›\x1b[0m ";
  const ultra = palette.raw.replace(prompt, "\x1b[1m\x1b[38;5;141m»\x1b[0m ");
  assert.ok(palette.raw.includes(prompt) && ultra !== palette.raw);
  assert.deepEqual(inspectChatComposer("codex", ultra, palette.pane), empty);
  assert.equal(modelPromptReady("codex", ultra), true);
  assert.equal(parseSessionActivity("codex", ultra).state, "idle");
});

test("a rule that does not frame the live prompt stays a row of the screen", () => {
  // The lower rule alone, as after a clipped capture: the footer has no blank row above.
  const rows = palette.raw.split("\n");
  const upper = rows.findIndex((row) => /─{36,}$/.test(row));
  const clipped = rows.toSpliced(upper, 1, "").join("\n");
  assert.equal(inspectChatComposer("codex", clipped, palette.pane).state, "unknown");
  assert.equal(currentModel("codex", clipped), null);
  // A transcript rule above an old prompt row is not the composer's.
  const quoted =
    "\x1b[38;5;244m────────\n\x1b[1;2m› \x1b[0mold\n\x1b[38;5;244m────────\n";
  const screen = quoted + palette.raw;
  const pane = { ...palette.pane, cursorY: palette.pane.cursorY + 3 };
  assert.deepEqual(inspectChatComposer("codex", screen, pane), empty);
  assert.equal(
    inspectChatComposer("codex", quoted, { ...pane, cursorY: 1 }).state,
    "unknown",
  );
});
