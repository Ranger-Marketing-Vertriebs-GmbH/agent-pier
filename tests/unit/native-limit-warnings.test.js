import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { nativeLimitWarnings } from "../../server/features/chat/native-limit-warnings.js";
const frames = JSON.parse(
  fs.readFileSync(new URL("../fixtures/native-input-queue.json", import.meta.url)),
);
const codex =
  "Heads up, you have less than 10% of your weekly limit left. Run /status for a breakdown.";
const claude = "You've used 90% of your weekly limit · resets Oct 4 at 12pm";
function codexFrame(text) {
  const { raw, pane } = frames.codex.snapshots.idle;
  const lines = raw.split("\n");
  lines.splice(0, 3, ...text.split("\n"));
  return {
    raw: lines.join("\n"),
    pane: { ...pane, cursorY: pane.cursorY - 3 + text.split("\n").length },
  };
}
function read(tool, frame) {
  return nativeLimitWarnings(tool, frame.raw, frame.pane);
}
function claudeFrame(text, draft = "") {
  const border = "─".repeat(100);
  return {
    raw: [
      claude,
      border,
      "❯ " + draft,
      border,
      "  ? for shortcuts",
      "  " + text,
      "",
    ].join("\n"),
    pane: { width: 100, height: 8, cursorX: 2, cursorY: 2 },
  };
}
test("Codex mirrors only complete styled native warning cells and deduplicates redraws", () => {
  const line = "\x1b[38;5;3m⚠ " + codex + "\x1b[39m";
  assert.deepEqual(read("codex", codexFrame(line)), [codex]);
  assert.deepEqual(read("codex", codexFrame(line + "\n" + line)), [codex]);
  assert.deepEqual(
    read("codex", codexFrame(line.replace("weekly limit", "weekly\n  limit"))),
    [codex],
  );
  for (const text of [
    codex,
    "⚠ " + codex,
    "• " + line,
    line.replace("breakdown.", "break…"),
    line.replace("Heads up", "Some other warning"),
  ])
    assert.deepEqual(read("codex", codexFrame(text)), []);
  assert.deepEqual(read("codex", frames.codex.snapshots.idle), []);
});
test("Claude recognizes native warning variants only below the composer", () => {
  for (const text of [
    claude,
    "Approaching session limit · resets 3pm",
    "You're close to your usage credit limit",
    "Approaching your 5-hour usage limit — Claude will wrap up the current step.",
  ])
    assert.deepEqual(read("claude", claudeFrame(text)), [text]);
  assert.deepEqual(read("claude", claudeFrame("", claude)), []);
  assert.deepEqual(
    read(
      "claude",
      claudeFrame("You've used 90% of your\n  weekly limit · resets Oct 4 at 12pm"),
    ),
    [claude],
  );
  assert.deepEqual(read("claude", claudeFrame("Unrelated notification")), []);
  const frame = claudeFrame(claude);
  assert.deepEqual(read("claude", { ...frame, pane: { ...frame.pane, height: 3 } }), []);
});
function below(...rows) {
  const border = "─".repeat(100);
  return nativeLimitWarnings("claude", [border, "❯ ", border, ...rows, ""].join("\n"), {
    width: 100,
    height: rows.length + 4,
    cursorX: 2,
    cursorY: 1,
  });
}
test("Claude reports notices assembled from the current CLI's parts in any order", () => {
  for (const text of [
    "90% of your weekly limit · resets 3pm",
    "resets 3pm · 90% of your weekly limit",
    "⚠ 5% of your Fable limit",
    "weekly limit · 90% used · resets Oct 4 at 12pm",
    "90% used · resets 3pm · weekly limit",
    "session limit: 100% used",
    "90% used · resets 3pm",
    "resets soon · 1% used · resets 3pm",
    "Approaching weekly limit · /usage for details",
    "● Approaching 5-hour limit",
    "Heads up · Approaching usage credits",
    "You're close to your Sonnet limit",
    "resets 3pm · You're close to your session limit",
    "You've hit your limit · resets 3pm",
    "⎿ You've hit your usage limit",
    "You've hit your session limit · /upgrade to continue",
    "/usage-credits to finish · You've hit your monthly spend limit",
    "Fable limit reached · continuing on Opus 5",
    "continuing on Opus 5 · Opus limit reached",
    "Usage limit reached · resets 3pm",
    "⚠ Usage limit reached",
    "You've reached your Fable limit for this week. Switch models?",
    "⚠ You've reached your Fable limit for this week.",
    "You've used your included Fable usage for this week. Continuing on Opus 5",
    "Note · You've used your included Fable usage for this week",
    "⏵⏵ auto mode on          You've used 88% of your weekly limit",
    "Approaching usage limit · resets at 5pm",
  ])
    assert.deepEqual(below("  ? for shortcuts", "  " + text), [text], text);
});
test("Claude's ordinary footer rows are no limit notices", () => {
  for (const text of [
    "12% context used",
    "Context left until auto-compact: 8%",
    "Context low (8% remaining) · Run /compact to compact & continue",
    "90% used",
    "0% of your weekly limit",
    "101% of your weekly limit",
    "weekly limit · 12% context used",
    "12% of your context",
    "? for shortcuts · ← for agents",
    "⏸ manual mode on · esc to interrupt · ← for agents",
    "⏵⏵ accept edits on (shift+tab to cycle)",
    "↓ 67.2k tokens",
    "Opus 5 · Claude Max",
    "Opus limit",
    "Approaching some limit",
    "◯ general-purpose  Explain why the Usage limit reached notice hides      7s",
    "/rate-limit-options     Show options when Usage limit reached",
  ])
    assert.deepEqual(below("  " + text), [], text);
});
test("a wrapped Claude notice is joined without the rows around it", () => {
  const footer = "  ⏵⏵ auto mode on (shift+tab to cycle)";
  for (const [first, second] of [
    ["You've used your included Fable usage for", "this week. Continuing on Opus 5"],
    ["weekly limit · 90% used ·", "resets 3pm"],
    ["weekly limit ·", "90% used · resets 3pm"],
    ["Fable limit reached · continuing on", "Opus 5"],
    ["90% used ·", "resets 3pm"],
  ])
    assert.deepEqual(below(footer, "  " + first, "  " + second), [first + " " + second]);
  assert.deepEqual(below("  You've hit your limit", "", footer), [
    "You've hit your limit",
  ]);
});
test("a changed Claude counter replaces the shown notice", () => {
  for (const percent of [88, 89])
    assert.deepEqual(below(`  ${percent}% of your weekly limit`), [
      `${percent}% of your weekly limit`,
    ]);
});

test("unsupported tools, malformed screens and missing composer evidence stay silent", () => {
  const frame = claudeFrame(claude);
  for (const tool of ["shell", "opencode", undefined])
    assert.deepEqual(read(tool, frame), []);
  assert.deepEqual(nativeLimitWarnings("claude", frame.raw, null), []);
  assert.deepEqual(
    nativeLimitWarnings("claude", frame.raw, { ...frame.pane, cursorY: 50 }),
    [],
  );
  assert.deepEqual(nativeLimitWarnings("claude", "x".repeat(300000), frame.pane), []);
  assert.deepEqual(read("claude", { ...frame, raw: claude }), []);
});

test("Codex 0.157.1 bold warning remains visible while its model-switch dialog covers the composer", () => {
  const raw =
    "\x1b[1m⚠ " +
    codex +
    "\x1b[0m\n\n  1. Switch model\n  2. Keep current model\n  enter select · esc back";
  const pane = { cursorX: 120, cursorY: 4, width: 120, height: 35 };
  assert.deepEqual(nativeLimitWarnings("codex", raw, pane), [codex]);
  assert.deepEqual(nativeLimitWarnings("codex", raw.replace("⚠", "•"), pane), []);
  assert.deepEqual(nativeLimitWarnings("codex", raw.replace("⚠", "› ⚠"), pane), []);
});
