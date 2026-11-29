import test from "node:test";
import assert from "node:assert/strict";
import {
  DeviceTyping,
  KEYS_BUDGET_MS,
  KEYS_MAX,
  KEYS_PIECE_FIRST,
  KEYS_PIECE_MIN,
  KEYS_PIECE_TARGET_MS,
  KEYS_PIECE_TIMEOUT_MS,
  KEYS_TEXT_MAX,
  MAX_TEXT,
  nextPiece,
  typedText,
  typingPlan,
} from "../../server/features/devices/device-typing.js";
import { KEY_PIECE } from "../../server/features/devices/device-input.js";

// How a text is typed (device-typing.js), decided from its characters, its length
// and whether scrcpy's server is installed; and the key path on a device that is
// driven by hand: what counts as typed is what a command finished in time.
const ascii = (length) => "0123456789".repeat(Math.ceil(length / 10)).slice(0, length);

test("the thresholds are the measured ones", () => {
  // At most 50 characters per command of keys; up to 200 characters as keys when
  // the clipboard could do it; 2000 at most where it cannot.
  assert.deepEqual(
    [KEY_PIECE, KEYS_MAX, KEYS_TEXT_MAX, MAX_TEXT],
    [50, 200, 2000, 10000],
  );
  // A command of keys must end well before Android drops what waited ten seconds,
  // and a whole text of keys inside the shortest deadline of a tool call (110 s),
  // a boot included.
  assert.deepEqual([KEYS_PIECE_TIMEOUT_MS, KEYS_BUDGET_MS], [8000, 60000]);
  // The first command is small on every device, and the following ones aim at
  // three seconds each.
  assert.deepEqual(
    [KEYS_PIECE_FIRST, KEYS_PIECE_MIN, KEYS_PIECE_TARGET_MS],
    [10, 5, 3000],
  );
});

test("a command of keys is sized by how fast the last one was typed", () => {
  assert.equal(nextPiece(), 10);
  // A quick device: twice as many each time, up to 50.
  assert.equal(nextPiece(10, 70), 20);
  assert.equal(nextPiece(20, 120), 40);
  assert.equal(nextPiece(40, 250), 50);
  assert.equal(nextPiece(50, 300), 50);
  assert.equal(nextPiece(10, 0), 20);
  // GitHub's Linux runner right after a boot: 245 ms a character.
  assert.equal(nextPiece(10, 2450), 12);
  assert.equal(nextPiece(12, 2940), 12);
  // Later, at 34 ms a character: 88 would fit, 50 is the most.
  assert.equal(nextPiece(12, 408), 24);
  assert.equal(nextPiece(48, 1632), 50);
  // A device that slows down gets smaller commands at once, never under five.
  assert.equal(nextPiece(50, 6000), 25);
  assert.equal(nextPiece(25, 7500), 10);
  assert.equal(nextPiece(10, 7900), 5);
  assert.equal(nextPiece(5, 7900), 5);
  // One quick command after a slow one is no reason to send more: the slower of
  // the last two paces counts.
  assert.equal(nextPiece(5, 733, 668), 5);
  assert.equal(nextPiece(5, 733), 10);
  assert.equal(nextPiece(10, 1918, 20), 15);
  // Whatever the pace, the next command is estimated at three seconds or less
  // unless it is the smallest one.
  for (const [size, took] of [
    [10, 100],
    [10, 2500],
    [33, 4100],
    [50, 7999],
  ]) {
    const next = nextPiece(size, took);
    assert.ok(next === 5 || (next * took) / size <= 3000, `${size} ${took}`);
    assert.ok(next >= 5 && next <= 50 && next <= 2 * size);
  }
});

test("line breaks of every kind are typed as one line break", () => {
  assert.equal(typedText("a\r\nb\rc\nd"), "a\nb\nc\nd");
  assert.equal(typedText("\r\r\n\n"), "\n\n\n");
  assert.equal(typedText("plain"), "plain");
  // Anything that is no text stays what it is, for the refusal.
  assert.equal(typedText(undefined), undefined);
  assert.deepEqual(typingPlan("a\r\nb", { helper: true }), {
    text: "a\nb",
    via: "clipboard",
  });
  // The limit counts what is typed.
  assert.equal(
    typingPlan("\r\n".repeat(MAX_TEXT), { helper: true }).text.length,
    MAX_TEXT,
  );
});

test("short ASCII is typed as keys, long ASCII through the clipboard where it can be", () => {
  const keys = (text, helper) => {
    const plan = typingPlan(text, { helper });
    assert.equal(plan.via, "keys");
    assert.equal(plan.text, text);
    assert.deepEqual(Object.keys(plan), ["text", "via"]);
  };
  // With scrcpy's server: keys up to the threshold (no clipboard side effect, and
  // a field that refuses pasted text takes them), the clipboard beyond it.
  keys("hello", true);
  keys(ascii(KEYS_MAX), true);
  assert.deepEqual(typingPlan(ascii(KEYS_MAX + 1), { helper: true }), {
    text: ascii(KEYS_MAX + 1),
    via: "clipboard",
  });
  assert.equal(typingPlan(ascii(MAX_TEXT), { helper: true }).via, "clipboard");
  assert.equal(typingPlan("Grüße", { helper: true }).via, "clipboard");
  // Without it: keys, up to what finishes inside a call.
  keys(ascii(KEYS_MAX + 1), false);
  keys(ascii(KEYS_TEXT_MAX), false);
  assert.throws(() => typingPlan(ascii(KEYS_TEXT_MAX + 1), { helper: false }), {
    code: "DEVICE_TEXT_TOO_LONG",
    status: 400,
  });
  assert.throws(() => typingPlan(ascii(MAX_TEXT), { helper: false }), {
    code: "DEVICE_TEXT_TOO_LONG",
  });
  for (const text of ["Grüße", "two\nlines", "a\r\nb"])
    assert.throws(() => typingPlan(text, { helper: false }), {
      code: "DEVICE_TEXT_COMPONENT_MISSING",
      status: 409,
    });
  // What can never be typed is refused first, with or without the helper.
  for (const helper of [true, false]) {
    assert.throws(() => typingPlan("bell \u0007", { helper }), {
      code: "DEVICE_TEXT_UNSUPPORTED",
    });
    assert.throws(() => typingPlan(ascii(MAX_TEXT + 1), { helper }), {
      code: "DEVICE_INPUT_INVALID",
    });
    assert.throws(() => typingPlan("", { helper }), { code: "DEVICE_INPUT_INVALID" });
  }
  // The owner's text field has its own bound.
  assert.throws(() => typingPlan(ascii(1001), { helper: true, max: 1000 }), {
    code: "DEVICE_INPUT_INVALID",
  });
});

// A device whose `input text` commands are answered by the test: `answer(shell,
// options, n)` resolves the adb answer of the n-th command or throws; each takes
// `took` ms of the clock, or `took(characters)`. `ran` holds each command's
// shell, time limit and how many characters it types.
const typedBy = (shell) =>
  shell
    .split(" && ")
    .map((part) => part.slice("input text '".length, -1).replaceAll("'\\''", "'"))
    .join("");
function byHand({ answer = () => ({ code: 0 }), took = 0, helper = false, signal } = {}) {
  const ran = [];
  let now = 0;
  const devices = {
    call: (id, work, context) =>
      work({
        signal,
        exec: async ([verb, shell], options) => {
          assert.equal(verb, "shell");
          const { length } = typedBy(shell);
          ran.push({ shell, timeoutMs: options.timeoutMs, length });
          now += typeof took === "function" ? took(length) : took;
          return answer(shell, options, ran.length);
        },
      }).then((value) => ({ value, context })),
  };
  const pieces = [];
  const typing = new DeviceTyping({
    devices,
    scrcpy: { server: () => (helper ? { file: "f", version: "5.0.1" } : null) },
    now: () => now,
    onPiece: (piece) => pieces.push(piece),
  });
  return { typing, ran, pieces, clock: () => now };
}

test("keys are typed command by command inside one call, and answer what was typed", async () => {
  const f = byHand();
  const caller = { kind: "session", id: "s1" };
  const text = `${ascii(120)} it's 100%sure`;
  const { value, context } = await f.typing.type("d1", text, { caller, start: false });
  assert.deepEqual(value, { typed: text.length, via: "keys" });
  // One call on the device's queue, as the caller, for all of it.
  assert.deepEqual(context, { caller, signal: undefined, start: false });
  // A small command first, then twice as many each time while the device is
  // quick, up to fifty.
  assert.deepEqual(
    f.ran.map(({ length }) => length),
    [10, 20, 40, 50, 14],
  );
  assert.equal(f.ran.map(({ shell }) => typedBy(shell)).join(""), text);
  assert.equal(f.ran[0].shell, `input text '${ascii(10)}'`);
  assert.equal(f.ran[4].shell, "input text ' it'\\''s 100%' && input text 'sure'");
  // Each command has the time after which its keys can no longer be trusted.
  assert.ok(f.ran.every(({ timeoutMs }) => timeoutMs === KEYS_PIECE_TIMEOUT_MS));
});

test("a command of keys that does not finish in time makes the text uncertain, never typed", async () => {
  // The third command takes too long: adb is ended, and what Android did with its
  // keys nobody knows.
  const slow = byHand({
    answer: (_shell, _options, n) => {
      if (n === 3) throw Object.assign(Error("timeout"), { code: "DEVICE_ADB_TIMEOUT" });
      return { code: 0 };
    },
  });
  await assert.rejects(slow.typing.type("d1", ascii(400)), (error) => {
    assert.equal(error.code, "DEVICE_TEXT_UNCERTAIN");
    assert.equal(error.status, 409);
    assert.match(error.detail, /^The first 30 of 400 characters were typed/);
    return true;
  });
  // Nothing more was sent after it.
  assert.equal(slow.ran.length, 3);

  // The device is so slow that the text would not finish inside the call: the
  // rest is not sent, and the answer says how far it came.
  const crawling = byHand({ took: 7000 });
  await assert.rejects(crawling.typing.type("d1", ascii(2000)), (error) => {
    assert.equal(error.code, "DEVICE_TEXT_UNCERTAIN");
    // Nine commands of 7 s fit into 60 s; the ninth ended after 63 s. After the
    // first, each is as small as a command gets.
    assert.match(error.detail, /^The first 50 of 2000 characters were typed/);
    return true;
  });
  assert.equal(crawling.ran.length, 9);
  assert.deepEqual(
    crawling.ran.map(({ length }) => length),
    [10, 5, 5, 5, 5, 5, 5, 5, 5],
  );
  // The last command's time is what was left of the whole.
  assert.equal(crawling.ran[8].timeoutMs, 4000);

  // The device refuses the first command: nothing was typed, and it says so.
  const refusing = byHand({ answer: () => ({ code: 1, stderr: "Error: no input" }) });
  await assert.rejects(refusing.typing.type("d1", ascii(120)), {
    code: "DEVICE_COMMAND_FAILED",
    detail: "Error: no input",
  });
  assert.equal(refusing.ran.length, 1);
  // A later one: what came before it is on the device.
  const later = byHand({ answer: (_s, _o, n) => ({ code: n === 2 ? 1 : 0 }) });
  await assert.rejects(later.typing.type("d1", ascii(120)), (error) => {
    assert.equal(error.code, "DEVICE_TEXT_UNCERTAIN");
    assert.match(error.detail, /^The first 10 of 120 characters were typed/);
    return true;
  });
});

test("a call that is ended while it types keeps the reason it was ended for", async () => {
  // The owner took the device, or the call's deadline came: the device service
  // names it (DEVICE_HELD, DEVICE_CALL_TIMEOUT), not this function.
  const controller = new AbortController();
  const f = byHand({
    signal: controller.signal,
    answer: (_shell, _options, n) => {
      if (n < 2) return { code: 0 };
      controller.abort();
      throw Object.assign(Error("cancelled"), { code: "DEVICE_ADB_CANCELLED" });
    },
  });
  await assert.rejects(f.typing.type("d1", ascii(300)), {
    code: "DEVICE_ADB_CANCELLED",
  });
  assert.equal(f.ran.length, 2);
});

test("a first command of several `input text` that fails may have typed some of them", async () => {
  // `100%sure` is two calls in one command: the first may have run.
  const split = byHand({ answer: () => ({ code: 1, stderr: "Error: no input" }) });
  await assert.rejects(split.typing.type("d1", "100%sure"), (error) => {
    assert.equal(error.code, "DEVICE_TEXT_UNCERTAIN");
    assert.match(error.detail, /^The first 0 of 8 characters were typed\./);
    assert.match(error.detail, /some of them may have arrived/);
    return true;
  });
  // One call that fails typed nothing.
  const whole = byHand({ answer: () => ({ code: 1, stderr: "Error: no input" }) });
  await assert.rejects(whole.typing.type("d1", "100% sure"), {
    code: "DEVICE_COMMAND_FAILED",
  });
});

// A device with scrcpy's server whose control socket is answered by the test.
function pasting({ acks, ended = false }) {
  const calls = [];
  const session = {
    ended,
    setClipboard: async (text, options) => {
      calls.push({ text, paste: !!options.paste });
      const answer = acks.shift();
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  const waits = [];
  const typing = new DeviceTyping({
    devices: { call: (id, work) => work({ spawnOn() {}, connect() {} }) },
    scrcpy: {
      server: () => ({ file: "f", version: "5.0.1" }),
      borrow: async () => ({ session, release() {} }),
    },
    wait: async (ms) => waits.push(ms),
  });
  return { typing, calls, waits };
}
const timeout = (previous) =>
  Object.assign(Error("timeout"), { code: "DEVICE_HELPER_TIMEOUT", previous });

test("a paste that is not acknowledged sets the clipboard back when it can, and says when it cannot", async () => {
  // What the clipboard held was read: it is set back after the pause.
  const back = pasting({ acks: [timeout("OWNER"), { previous: null }] });
  await assert.rejects(back.typing.type("d1", "Grüße"), (error) => {
    assert.equal(error.code, "DEVICE_TEXT_UNCERTAIN");
    assert.equal(error.detail, undefined);
    return true;
  });
  assert.deepEqual(back.calls, [
    { text: "Grüße", paste: true },
    { text: "OWNER", paste: false },
  ]);
  assert.deepEqual(back.waits, [300]);
  // It was not read, the server ended, or setting it back fails as well.
  for (const acks of [[timeout(undefined)], [timeout("OWNER"), timeout(undefined)]]) {
    const kept = pasting({ acks });
    await assert.rejects(kept.typing.type("d1", "Grüße"), {
      code: "DEVICE_TEXT_UNCERTAIN",
      detail: "The text may still be in the device's clipboard.",
    });
  }
  const gone = pasting({ acks: [timeout("OWNER")], ended: true });
  await assert.rejects(gone.typing.type("d1", "Grüße"), {
    code: "DEVICE_TEXT_UNCERTAIN",
    detail: "The text may still be in the device's clipboard.",
  });
  assert.equal(gone.calls.length, 1);
});

test("a device too slow for one command of 49 characters types them in smaller ones", async () => {
  // GitHub's Linux runner in its first seconds with Chrome: a start of `input`
  // of 400 ms and 245 ms a character. All 49 at once would take 12.4 s, longer
  // than a command may; sized by the pace, each stays near three seconds.
  const slow = byHand({ took: (characters) => 400 + 245 * characters });
  const text = "a b %s|100%sure $HOME;`id`\"q\"'x'\\n&<>(){}*?!~# -d";
  assert.equal(text.length, 49);
  const { value } = await slow.typing.type("d1", text);
  assert.deepEqual(value, { typed: 49, via: "keys" });
  assert.equal(slow.ran.map(({ shell }) => typedBy(shell)).join(""), text);
  assert.deepEqual(
    slow.ran.map(({ length }) => length),
    [10, 10, 10, 10, 9],
  );
  // What was typed is told command by command, with its time.
  assert.deepEqual(slow.pieces, [
    { characters: 10, ms: 2850 },
    { characters: 10, ms: 2850 },
    { characters: 10, ms: 2850 },
    { characters: 10, ms: 2850 },
    { characters: 9, ms: 2605 },
  ]);
  assert.ok(slow.pieces.every(({ ms }) => ms < KEYS_PIECE_TIMEOUT_MS));
  assert.equal(slow.clock(), 14005);
  // The same device later, at 34 ms a character: the commands grow again.
  const later = byHand({ took: (characters) => 300 + 34 * characters });
  await later.typing.type("d1", ascii(600));
  assert.deepEqual(
    later.ran.map(({ length }) => length).slice(0, 5),
    [10, 20, 40, 50, 50],
  );
  assert.ok(later.clock() < 30000, String(later.clock()));
});
