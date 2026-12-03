import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  nativeInputQueue,
  inputHash,
} from "../../server/features/chat/native-input-queue.js";

// Real Claude Code 2.1.335 frames: a turn is busy and messages wait in the native
// queue. Claude draws them in the transcript as gray `❯` rows above the spinner,
// usually under a "⎿  Queued · ctrl+x ctrl+s to send now" hint; sent prompts keep
// white text on Claude's message background.
const read = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../fixtures/tui-input/${name}`, import.meta.url)));
const frames = read("claude-2.1.335-queue.json");
const queue = ({ raw, pane }) => nativeInputQueue("claude", raw, pane);
const hashes = (...texts) => texts.map(inputHash);

test("claude 2.1.335 reads queued rows in the transcript, not sent prompts", () => {
  assert.deepEqual(queue(frames.queueOne), hashes("second queued message"));
  // Several entries, one of them twice; the in-flight prompt above is not queued.
  assert.deepEqual(
    queue(frames.queueThree),
    hashes("AP_PROBE_SECOND", "AP_PROBE_THIRD", "AP_PROBE_SECOND"),
  );
  // Wrapped and multi-line entries look alike and stay unknown.
  assert.deepEqual(queue(frames.queueWrapped), hashes("AP_PROBE_SHORT"));
  // A resize leaves blank rows between the queue and the spinner.
  assert.deepEqual(queue(frames.queueResized50), hashes("AP_PROBE_SECOND"));
  // 24 columns: the hint loses its "Queued" label and is truncated.
  assert.deepEqual(
    queue(frames.queueNarrow24),
    hashes("AP_PROBE_SECOND", "AP_PROBE_THIRD"),
  );
  assert.deepEqual(queue(frames.queueHook), hashes("second queued message"));
});

test("claude 2.1.335 reads a queued row without the send-now hint", () => {
  // Recaptured in #940: no hint yet, many blank rows above the spinner.
  const frame = read("claude-busy-queued-native.json");
  assert.doesNotMatch(frame.raw, /to send now/);
  assert.deepEqual(queue(frame), hashes("AP_PROBE_SECOND"));
});

test("claude wraps long tokens, CJK and emoji rows instead of clipping them", () => {
  // 24 columns hold width - 3 cells: 21 characters fit, 22 wrap; a long URL
  // collapses to "… +2 lines". Entries here are separated by blank rows.
  assert.deepEqual(
    queue(frames.queueWrap24),
    hashes("日本語キュー", "🚀 ship it 🎉", "AP_PROBE_SECOND_abcde"),
  );
});

test("prompts Claude already sent never read as queued", () => {
  for (const name of [
    "queueOneSent",
    "queueThreeSent",
    "queueWrappedSent",
    "queueNoColorSent",
  ])
    assert.deepEqual(queue(frames[name]), [], name);
  // The same rows in white (sent) while the queued placeholder still shows.
  const { raw, pane } = frames.queueOne;
  const white = raw.replace(
    "\x1b[38;2;153;153;153m❯ second queued message",
    "\x1b[38;2;153;153;153m❯ \x1b[38;2;255;255;255msecond queued message",
  );
  assert.notEqual(white, raw);
  assert.deepEqual(queue({ raw: white, pane }), []);
});

test("without color only the entry right above the Queued hint counts", () => {
  // Sent and queued rows look alike there; the hint marks the last queued one.
  assert.deepEqual(queue(frames.queueNoColor), hashes("AP_PROBE_THIRD"));
  const { raw, pane } = frames.queueNoColor;
  const unhinted = raw.replace("  ⎿  Queued · ctrl+x ctrl+s to send now", "");
  assert.notEqual(unhinted, raw);
  assert.deepEqual(queue({ raw: unhinted, pane }), []);
});

test("queue chrome must belong to the queued placeholder and the transcript tail", () => {
  const { raw, pane } = frames.queueOne;
  for (const changed of [
    raw.replace("ress up to edit queued messages", "lease fix lint errors"),
    raw.replace("ress up to edit queued messages", "ress up to edit quiet messages"),
    // An assistant reply below the gray row: the row is not the queue tail.
    raw.replace(
      "\x1b[38;2;153;153;153m\x1b[49m  ⎿  Queued · ctrl+x ctrl+s to send now\x1b[39m",
      "\x1b[38;2;255;255;255m\x1b[49m⏺\x1b[39m Synthetic reply",
    ),
  ]) {
    assert.notEqual(changed, raw);
    assert.deepEqual(queue({ raw: changed, pane }), []);
  }
  assert.deepEqual(queue({ raw, pane: { ...pane, cursorX: 5 } }), []);
  // A queued prompt that reads like the hint is still a prompt, not the hint.
  const hintLike = raw.replace(
    "second queued message",
    "Queued · ctrl+x ctrl+s to send now",
  );
  assert.deepEqual(queue({ raw: hintLike, pane }), [
    inputHash("Queued · ctrl+x ctrl+s to send now"),
  ]);
  // A clipped or summarised entry is never confirmed.
  const clipped = raw.replace("second queued message", "second queued mess…");
  assert.deepEqual(queue({ raw: clipped, pane }), []);
});
