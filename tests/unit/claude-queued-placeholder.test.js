import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  nativeInputQueue,
  inputHash,
} from "../../server/features/chat/native-input-queue.js";
import { claudePlaceholder } from "../../server/features/sessions/claude-composer.js";

const read = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/tui-input/${name}`, import.meta.url)));
const hashes = (...texts) => texts.map(inputHash);

test("only the queued placeholder satisfies the queued placeholder check", () => {
  const pane = { cursorX: 2 };
  const dim = (text) =>
    `\x1b[38;2;153;153;153m❯ \x1b[7m\x1b[39m${text[0]}\x1b[0;2m${text.slice(1)}`;
  assert.equal(claudePlaceholder(dim("Try 'fix lint errors'"), pane), true);
  assert.equal(
    claudePlaceholder(dim("Try 'fix lint errors'"), pane, { queued: true }),
    false,
  );
  for (const text of ["Press up to edit queued messages", "Press up to edit queu…"])
    assert.equal(claudePlaceholder(dim(text), pane, { queued: true }), true, text);
  // A colored Claude always dims its placeholder: undimmed text there is typed.
  const typed = dim("Press up to edit queued messages").replace("\x1b[0;2m", "\x1b[0m");
  assert.equal(claudePlaceholder(typed, pane, { queued: true }), false);
  // A typed row with its cursor on the first character is never a placeholder.
  assert.equal(claudePlaceholder(typed, pane), false);
  // Without color the queued placeholder needs the empty-prompt footer hint.
  const colorless = "❯ \x1b[7mP\x1b[0mress up to edit queued messages";
  for (const [footer, empty] of [
    ["  ⏸ manual mode on · esc to interrupt · ← for agents", true],
    ["  ⏸ manual mode on · esc to int…", true],
    ["  ⏸ manual mode on · ? for shortcuts · ← for agents", true],
    ["  ⏸ manual mode on · esc to…", false],
    ["  ⏸ manual mode on · …", false],
    ["  ⏸ manual mode on", false],
    [undefined, false],
  ])
    for (const queued of [true, false])
      assert.equal(claudePlaceholder(colorless, pane, { queued, footer }), empty, footer);
});

test("other queue layouts keep their clipped-row limit of width - 10", () => {
  const { codex } = read("../native-input-queue.json");
  const { raw, pane } = codex.snapshots.queued;
  const text = (length) => "x".repeat(length);
  const at = (length) =>
    nativeInputQueue("codex", raw.replace("AP_PROBE_SECOND", text(length)), pane);
  assert.deepEqual(at(pane.width - 11), hashes(text(pane.width - 11)));
  assert.deepEqual(at(pane.width - 10), []);
});
