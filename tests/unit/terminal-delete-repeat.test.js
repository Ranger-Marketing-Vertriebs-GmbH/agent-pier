import test from "node:test";
import assert from "node:assert/strict";
import {
  attachDeleteRepeat,
  isIosDevice,
  placeholder,
} from "../../web/features/terminal/terminal-delete-repeat.js";

const DEL = "\x7f";
const WORD = "\x17";

// The parts of xterm 6 that read or write its hidden textarea: a handled keydown is
// prevented and sent, Enter clears the field, keyCode 229 compares the value one timer
// later, and a composition is read from where it started.
function fakeTerminal(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const listeners = {};
  const captured = {};
  const dataListeners = new Set();
  const sent = [];
  const textarea = {
    value: "",
    selectionStart: 0,
    selectionEnd: 0,
    style: {},
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    },
    addEventListener: (type, listener) => (listeners[type] ||= new Set()).add(listener),
    removeEventListener: (type, listener) => listeners[type]?.delete(listener),
    // Capturing listeners of the parent run before xterm's own on the textarea.
    parentElement: {
      addEventListener: (type, listener) => (captured[type] ||= new Set()).add(listener),
      removeEventListener: (type, listener) => captured[type]?.delete(listener),
    },
  };
  const emit = (type, init = {}) => {
    const event = {
      type,
      ...init,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
    };
    for (const listener of [...(captured[type] || [])]) listener(event);
    if (!event.stopped)
      for (const listener of [...(listeners[type] || [])]) listener(event);
    return event;
  };
  const data = (value) => {
    sent.push(value);
    for (const listener of [...dataListeners]) listener(value);
  };
  const edit = (value) => {
    textarea.value = value;
    textarea.setSelectionRange(value.length, value.length);
  };
  const keydown = (event) => {
    if (event.keyCode === 229) {
      const before = textarea.value;
      setTimeout(() => {
        const after = textarea.value;
        if (after.length > before.length) data(after.replace(before, ""));
        else if (after.length < before.length) data(DEL);
        else if (after !== before) data(after);
      }, 0);
      return;
    }
    if (event.key === "Backspace") data(event.altKey ? "\x1b\x7f" : DEL);
    else if (event.key === "Enter") {
      edit("");
      data("\r");
    } else data(event.key);
    event.preventDefault();
  };
  textarea.addEventListener("keydown", keydown);
  let compositionStart = 0;
  textarea.addEventListener("compositionstart", () => {
    compositionStart = textarea.value.length;
  });
  textarea.addEventListener("compositionend", () =>
    setTimeout(() => {
      const text = textarea.value.slice(compositionStart);
      if (text) data(text);
    }, 0),
  );
  const terminal = {
    textarea,
    input: data,
    onData(listener) {
      dataListeners.add(listener);
      return { dispose: () => dataListeners.delete(listener) };
    },
  };
  return {
    terminal,
    textarea,
    sent,
    emit,
    edit,
    data,
    settle: () => t.mock.timers.tick(1),
    listenerCount: () =>
      [...Object.values(listeners), ...Object.values(captured)].reduce(
        (sum, set) => sum + set.size,
        dataListeners.size,
      ),
  };
}

// Recorded on iOS 26.5: a held delete key sends keydown and keyup per tick, and further
// ticks only while a character stands before the caret. xterm's stylesheet sets
// `white-space: nowrap`, which collapses a lone space: iOS does not count that one. A
// keydown that is not prevented is followed by beforeinput; from the 22nd tick on iOS
// deletes by word and sends that beforeinput twice.
const characterTicks = 21;
function holdDelete({ textarea, emit, edit, settle }, ticks) {
  for (let tick = 0; tick < ticks; tick++) {
    const before = textarea.value.slice(0, textarea.selectionStart);
    if (tick && !(textarea.style.whiteSpace === "pre" ? before : before.trim())) return;
    const key = { key: "Backspace", keyCode: 8, repeat: tick > 0 };
    if (!emit("keydown", key).defaultPrevented) {
      const byWord = tick >= characterTicks;
      const inputType = byWord ? "deleteWordBackward" : "deleteContentBackward";
      for (let count = 0; count < (byWord ? 2 : 1); count++) {
        if (emit("beforeinput", { inputType, cancelable: true }).defaultPrevented)
          continue;
        edit(byWord ? "" : textarea.value.slice(0, -1));
        emit("input", { inputType });
      }
    }
    emit("keyup", key);
    settle();
  }
}

test("without the placeholder a held delete key sends a single delete", (t) => {
  const fake = fakeTerminal(t);
  fake.emit("focus");
  holdDelete(fake, 10);
  assert.deepEqual(fake.sent, [DEL]);
});

test("a held delete key sends one delete per repeat", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("focus");
  holdDelete(fake, 10);
  assert.deepEqual(fake.sent, Array(10).fill(DEL));
});

test("the by-word stage of a long hold deletes one word per tick", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("focus");
  holdDelete(fake, characterTicks + 4);
  assert.deepEqual(fake.sent, [
    ...Array(characterTicks).fill(DEL),
    ...Array(4).fill(WORD),
  ]);
  assert.equal(fake.textarea.value, placeholder);
  // The next tap is a single character again.
  fake.sent.length = 0;
  holdDelete(fake, 1);
  assert.deepEqual(fake.sent, [DEL]);
});

test("a long hold leaves text the browser kept in the field alone", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.edit(`${placeholder}你好`);
  holdDelete(fake, characterTicks + 2);
  assert.deepEqual(fake.sent, [...Array(characterTicks).fill(DEL), WORD, WORD]);
  assert.equal(fake.textarea.value, `${placeholder}你好`);
});

test("a hardware key repeats without keyup and stays with xterm", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("focus");
  for (let tick = 0; tick < 30; tick++) {
    const event = fake.emit("keydown", {
      key: "Backspace",
      keyCode: 8,
      repeat: tick > 0,
    });
    assert.equal(event.defaultPrevented, true);
  }
  assert.deepEqual(fake.sent, Array(30).fill(DEL));
});

test("modified deletes, other keys and compositions are not taken from xterm", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("focus");
  const repeat = (event) => {
    fake.emit("keydown", { ...event, repeat: false });
    fake.emit("keyup", event);
    fake.sent.length = 0;
    return fake.emit("keydown", { ...event, repeat: true }).stopped;
  };
  assert.equal(repeat({ key: "Backspace", keyCode: 8 }), true);
  fake.emit("beforeinput", { inputType: "deleteContentBackward" });
  assert.equal(repeat({ key: "Backspace", keyCode: 8, altKey: true }), false);
  assert.deepEqual(fake.sent, ["\x1b\x7f"]);
  assert.equal(repeat({ key: "a", keyCode: 65 }), false);
  assert.equal(repeat({ key: "Backspace", keyCode: 229 }), false);
  fake.emit("compositionstart");
  assert.equal(repeat({ key: "Backspace", keyCode: 8 }), false);
});

test("input outside a held delete key is never cancelled", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("focus");
  holdDelete(fake, 3);
  fake.sent.length = 0;
  for (const inputType of ["insertText", "deleteContentBackward", "deleteWordBackward"])
    assert.equal(fake.emit("beforeinput", { inputType }).defaultPrevented, false);
  assert.deepEqual(fake.sent, []);
});

test("delete keeps repeating after Enter, paste and a refocus cleared the field", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  const clears = [
    () => fake.emit("keydown", { key: "Enter", keyCode: 13 }),
    () => {
      fake.data("pasted");
      fake.edit("");
    },
    () => {
      fake.edit("");
      fake.emit("focus");
    },
  ];
  for (const clear of clears) {
    clear();
    fake.settle();
    fake.sent.length = 0;
    holdDelete(fake, 4);
    assert.deepEqual(fake.sent, Array(4).fill(DEL));
  }
});

test("the caret returns behind the placeholder after the keyboard moved it", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("focus");
  fake.textarea.setSelectionRange(0, 0);
  holdDelete(fake, 1);
  assert.equal(fake.textarea.selectionStart, placeholder.length);
});

test("text the browser left in the field stays untouched", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.edit("Hello ");
  fake.textarea.setSelectionRange(2, 2);
  fake.emit("focus");
  fake.emit("input", { inputType: "insertText" });
  fake.settle();
  assert.equal(fake.textarea.value, "Hello ");
  assert.equal(fake.textarea.selectionStart, 2);
});

test("a composition is sent without the placeholder and never edited", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("focus");
  fake.emit("compositionstart");
  // The keyboard replaces the whole field while composing.
  fake.edit("");
  fake.emit("input", { isComposing: true });
  fake.settle();
  assert.equal(fake.textarea.value, "");
  fake.edit(`${placeholder}日本`);
  fake.emit("compositionend");
  fake.settle();
  assert.deepEqual(fake.sent, ["日本"]);
});

test("a cancelled composition gets the placeholder back", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("compositionstart");
  fake.edit("");
  fake.emit("compositionend");
  fake.settle();
  assert.equal(fake.textarea.value, placeholder);
  assert.deepEqual(fake.sent, []);
});

test("a delete with keyCode 229 is sent once, not hidden by the refill", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("focus");
  fake.emit("keydown", { key: "Unidentified", keyCode: 229 });
  fake.edit("");
  fake.emit("input", { inputType: "deleteContentBackward" });
  fake.settle();
  assert.deepEqual(fake.sent, [DEL]);
  assert.equal(fake.textarea.value, placeholder);
});

test("a refill that is still waiting is not sent as typed text", (t) => {
  const fake = fakeTerminal(t);
  attachDeleteRepeat(fake.terminal);
  fake.emit("keydown", { key: "Enter", keyCode: 13 });
  fake.emit("keydown", { key: "Unidentified", keyCode: 229 });
  fake.settle();
  assert.deepEqual(fake.sent, ["\r"]);
});

test("detaching removes every listener and the waiting refill", (t) => {
  const fake = fakeTerminal(t);
  const before = fake.listenerCount();
  const detach = attachDeleteRepeat(fake.terminal);
  fake.data("x");
  detach();
  fake.settle();
  assert.equal(fake.listenerCount(), before);
  assert.equal(fake.textarea.value, "");
  assert.equal(fake.textarea.style.whiteSpace, "");
});

test("only iPhone, iPod and iPad count as iOS devices", () => {
  const mac =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15";
  assert.equal(
    isIosDevice({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)" }),
    true,
  );
  // iPadOS reports a Mac; only the touch screen tells them apart.
  assert.equal(isIosDevice({ userAgent: mac, maxTouchPoints: 5 }), true);
  assert.equal(isIosDevice({ userAgent: mac, maxTouchPoints: 0 }), false);
  assert.equal(
    isIosDevice({ userAgent: "Mozilla/5.0 (Linux; Android 16)", maxTouchPoints: 5 }),
    false,
  );
});
