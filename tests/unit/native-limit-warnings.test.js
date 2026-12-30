import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { claudeComposerBox } from "../../server/features/sessions/claude-composer.js";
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
test("Claude recognizes native warning variants below the composer", () => {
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
    "90% used · weekly limit · resets 3pm",
    "Monthly spend limit reached",
    "Session limit reached · resets 3pm",
    "Opus 5 limit reached",
    "Approaching Opus 5 limit",
    "You've hit your org's monthly spend limit · resets Oct 4",
    "You've hit your monthly limit",
    "You've hit your weekly Opus limit · resets 3pm",
    "You've hit your Opus 5 limit",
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
    "90% used · resets 3pm",
    "5h 12% used · resets in 2h",
    "Context limit reached · /compact",
    "Time limit reached",
    "Token limit reached",
    "Rate limit reached",
    "Output limit reached",
    "File size limit reached",
    "Approaching Context limit",
    "You're close to your Turn limit",
    "You've reached your Message limit",
    "A discussion of the weekly limit and how 90% of it went",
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
    ["You've used", "90% of your weekly limit"],
    ["Fable limit reached · Continuing on", "Opus 5"],
  ])
    assert.deepEqual(below(footer, "  " + first, "  " + second), [first + " " + second]);
  assert.deepEqual(below("  You've hit your limit", "", footer), [
    "You've hit your limit",
  ]);
});
test("a wrapped slash-menu description is no limit notice", () => {
  assert.deepEqual(
    below(
      "  /rate-limit-options     Show what to do once the",
      "                          Usage limit reached notice shows, or",
      "                          Approaching weekly limit",
      "  /usage                  Show the limits",
    ),
    [],
  );
  assert.deepEqual(
    below("  /usage                  Show the limits", "  Approaching weekly limit"),
    ["Approaching weekly limit"],
  );
});
test("Claude notice text above the composer or in the draft is ignored", () => {
  const border = "─".repeat(100);
  const quote = "⏺ The screen said: Usage limit reached · resets 3pm";
  assert.deepEqual(
    nativeLimitWarnings(
      "claude",
      [quote, border, "❯ " + claude, border, "  ? for shortcuts", ""].join("\n"),
      { width: 100, height: 6, cursorX: 2, cursorY: 2 },
    ),
    [],
  );
});

// A screen with `rows` directly above the composer's top rule.
function above(width, ...rows) {
  const border = "─".repeat(width);
  return nativeLimitWarnings(
    "claude",
    [...rows, border, "❯ ", border, "  ? for shortcuts", ""].join("\n"),
    { width, height: rows.length + 5, cursorX: 2, cursorY: rows.length + 1 },
  );
}
test("Claude's notice on the row above the composer is reported (live captures)", () => {
  const cut = "You've used 95% of your Fable limit · resets …";
  assert.deepEqual(
    above(
      50,
      "  Vorhaben werden?",
      "",
      "✻ Waiting for 1 background agent to finish",
      "  " + cut,
    ),
    [cut],
  );
  const whole =
    "You've used 95% of your Fable limit · resets Jan 1, 2027 at 4pm (Europe/Berlin)";
  const row = whole.padStart(147);
  assert.deepEqual(
    above(
      149,
      '     "$S/scripts/review-…',
      "",
      "✽ Bunning… (7s · ↓ 380 tokens · thinking)",
      row,
    ),
    [whole],
  );
  for (const last of [
    "",
    "✻ Crunched for 5s · done 1:49 PM",
    "  ctrl+x ctrl+s to send now",
  ])
    assert.deepEqual(above(149, "❯ hello", last, row), [whole], last);
});
test("a tip or a task list under the spinner does not hide the notice", () => {
  // Composed: spinner and tip are the captured rows of queueTwo in
  // tui-input/claude-2.1.280-screens.json, the notice is the live capture. No capture
  // has both. The task list follows the tip's layout; no fixture holds one.
  const notice = "You've used 95% of your Fable limit · resets …";
  const spinner = "✻ Schlepping… ";
  const row = notice.padStart(118);
  for (const block of [
    ["  ⎿  Tip: Use /memory to view and manage Claude memory"],
    ["  ⎿  Tip: Use /memory to view", "     and manage Claude memory"],
    ["  ⎿  ◼ Read the code", "     ◻ Write the test", "       with two screens"],
  ]) {
    assert.deepEqual(above(120, "", spinner, ...block, row), [notice], block[0]);
    // The same block below a prompt, a tool call or a paragraph is transcript.
    for (const owner of ["❯ /model", "⏺ Bash(ls)", "  Creating marker", ""])
      assert.deepEqual(above(120, "", owner, ...block, row), [], owner);
  }
});
test("every known notice counts above the composer, also when it is cut", () => {
  // Composed: known wordings on the row of the live capture.
  for (const [width, text] of [
    [120, "You've used your included Fable usage for this week"],
    [120, "⚠ You've used your included Fable usage for this week. Continuing on Opus 5"],
    [120, "Approaching your 5-hour usage limit — Claude will wrap up the current step."],
    [50, "Approaching your 5-hour usage limit — Claude …"],
    [40, "You've used 95% of your Fable li…"],
    [36, "You've used 95% of your F…"],
    [44, "You've used 95% of your monthly sp…"],
    [40, "You've used 95% of your Opus 5 l…"],
  ])
    assert.deepEqual(above(width, "", text.padStart(width - 2)), [text], text);
  for (const text of [
    "You've used 95% of your context w…",
    "You've used 95% of your F",
    "Approaching your…",
    "Note · You've used your included Fable usage for this week",
  ])
    assert.deepEqual(above(100, "", text.padStart(98)), [], text);
});
test("transcript text above the composer is no limit notice", () => {
  // Live capture: a conversation about limit notices.
  assert.deepEqual(
    above(
      50,
      "     your, hit/reached/limit reached, included",
      "     usage). Inferred from 2.1.358 strings; no",
      "     live capture. Ope…",
      "",
      "✻ Waiting for 1 background agent to finish",
      "",
    ),
    [],
  );
  const notice = "You've used 95% of your Fable limit · resets …";
  for (const rows of [
    // Not at the right edge.
    ["⏺ It said:", "", "  " + notice.slice(0, -2)],
    ["", "⏺ " + notice],
    ["", notice],
    // At the right edge, but a line of the paragraph above it.
    ["⏺ The screen said this a moment ago:", "  " + notice],
    ["❯ my screen says", "  " + notice],
    ["  the screen said", "  " + notice],
    // At the right edge, but inside a sentence.
    ["", "  So 95% of your weekly limit has been used now".padEnd(48, "!")],
    // Not directly above the composer.
    ["  " + notice, ""],
  ])
    assert.deepEqual(above(50, ...rows), [], rows.join("|"));
});

// Every captured or reconstructed Claude Code screen under tests/fixtures.
async function claudeScreens() {
  const root = new URL("../fixtures/", import.meta.url);
  const text = (name) => fs.readFileSync(new URL(name, root), "utf8");
  const screens = [];
  const add = (name, raw, pane) => {
    const rows = raw.split("\n");
    const prompt = rows.findLastIndex((row) =>
      stripVTControlCharacters(row).startsWith("❯"),
    );
    screens.push({
      name,
      raw,
      pane: pane || {
        width: Math.max(...rows.map((row) => stripVTControlCharacters(row).length)),
        height: rows.length,
        cursorX: 2,
        cursorY: Math.max(prompt, 0),
      },
    });
  };
  const walk = (name, value) => {
    if (!value || typeof value !== "object") return;
    if (typeof value.raw === "string") add(name, value.raw, value.pane);
    for (const [key, item] of Object.entries(value)) walk(name + " " + key, item);
  };
  for (const file of fs.readdirSync(new URL("tui-input/", root)))
    if (file.startsWith("claude")) walk(file, JSON.parse(text("tui-input/" + file)));
  walk("native-input-queue.json", frames.claude);
  for (const file of fs.readdirSync(new URL("models/", root)))
    if (file.startsWith("claude") && file.endsWith(".ansi"))
      add(file, text("models/" + file));
  for (const file of ["added-folder", "folder-trust", "startup-prompts"]) {
    const module = await import(`../fixtures/requests/claude-${file}.js`);
    for (const [name, screen] of Object.entries(module))
      if (typeof screen === "function") add(name, screen());
  }
  return screens;
}
test("no Claude Code fixture screen reads as a limit notice", async () => {
  const screens = await claudeScreens();
  assert.ok(screens.length > 200, String(screens.length));
  const boxed = screens.filter(({ raw, pane }) => claudeComposerBox(raw, pane));
  assert.ok(boxed.length > 100, String(boxed.length));
  for (const { name, raw, pane } of screens)
    assert.deepEqual(nativeLimitWarnings("claude", raw, pane), [], name);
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
