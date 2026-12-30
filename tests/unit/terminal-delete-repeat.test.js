import test from "node:test";
import assert from "node:assert/strict";
import {
  attachDeleteRepeat,
  isIosDevice,
  placeholder,
} from "../../web/features/terminal/terminal-delete-repeat.js";

const DEL = "\x7f";

// The parts of xterm 6 that read or write its hidden textarea: a handled keydown is
// prevented and sent, Enter clears the field, keyCode 229 compares the value one timer
// later, and a composition is read from where it started.
function fakeTerminal(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const listeners = {};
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
  };
  const emit = (type, event = {}) => {
    for (const listener of [...(listeners[type] || [])]) listener({ type, ...event });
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
    } else if (event.key === "Backspace") data(DEL);
    else if (event.key === "Enter") {
      edit("");
      data("\r");
    } else data(event.key);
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
      Object.values(listeners).reduce((sum, set) => sum + set.size, dataListeners.size),
  };
}

// Recorded on iOS 26.5: a held delete key sends keydown and keyup per tick, and further
// ticks only while a character stands before the caret. xterm's stylesheet sets
// `white-space: nowrap`, which collapses a lone space: iOS does not count that one.
function holdDelete({ textarea, emit, settle }, ticks) {
  for (let tick = 0; tick < ticks; tick++) {
    const before = textarea.value.slice(0, textarea.selectionStart);
    if (tick && !(textarea.style.whiteSpace === "pre" ? before : before.trim())) return;
    emit("keydown", { key: "Backspace", keyCode: 8, repeat: tick > 0 });
    emit("keyup", { key: "Backspace", keyCode: 8, repeat: tick > 0 });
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
