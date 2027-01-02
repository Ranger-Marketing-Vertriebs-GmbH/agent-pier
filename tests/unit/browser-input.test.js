import test from "node:test";
import assert from "node:assert/strict";
import {
  CdpInput,
  clipboardShortcut,
  editCommands,
  inputCalls,
  keyEvent,
  toViewport,
  validateInput,
} from "../../server/features/assistants/browser-input.js";

const metrics = { cssWidth: 1280, cssHeight: 800 };

test("pointer fractions map to the page's CSS pixels and stay inside it", () => {
  assert.deepEqual(toViewport({ x: 0.5, y: 0.25 }, metrics), { x: 640, y: 200 });
  assert.deepEqual(toViewport({ x: 1, y: 1 }, metrics), { x: 1279, y: 799 });
  assert.deepEqual(toViewport({ x: 0, y: 0 }, metrics), { x: 0, y: 0 });
  // Before the first frame there is nothing to map to.
  assert.equal(toViewport({ x: 0.5, y: 0.5 }, null), null);
  assert.equal(toViewport({ x: 0.5, y: 0.5 }, { cssWidth: 0, cssHeight: 10 }), null);
});

test("only well-formed input commands pass", () => {
  assert.deepEqual(
    validateInput({
      type: "pointer",
      action: "down",
      x: 0.1,
      y: 0.2,
      button: "left",
      buttons: 1,
      clickCount: 1,
    }),
    {
      type: "pointer",
      action: "down",
      x: 0.1,
      y: 0.2,
      button: "left",
      buttons: 1,
      clickCount: 1,
      modifiers: 0,
    },
  );
  for (const bad of [
    null,
    { type: "pointer", action: "down", x: 1.5, y: 0 },
    { type: "pointer", action: "drag", x: 0, y: 0 },
    { type: "pointer", action: "down", x: 0, y: 0, button: "back" },
    { type: "pointer", action: "down", x: 0, y: 0, modifiers: 99 },
    { type: "key", action: "down", key: "" },
    { type: "key", action: "down", key: "a".repeat(40) },
    { type: "key", action: "press", key: "a" },
    { type: "text", text: "" },
    { type: "text", text: "x".repeat(4001) },
    { type: "script", code: "alert(1)" },
  ])
    assert.equal(validateInput(bad), null, JSON.stringify(bad));
  assert.deepEqual(validateInput({ type: "wheel", x: 0.5, y: 0.5, deltaY: 99999 }), {
    type: "wheel",
    x: 0.5,
    y: 0.5,
    deltaX: 0,
    deltaY: 2000,
    modifiers: 0,
  });
  // A paste is inserted text.
  assert.deepEqual(validateInput({ type: "paste", text: "Passwort" }), {
    type: "text",
    text: "Passwort",
  });
});

test("keys become CDP key events: characters with text, shortcuts and special keys raw", () => {
  assert.deepEqual(
    keyEvent({ action: "down", key: "a", code: "KeyA", text: "", modifiers: 0 }),
    {
      type: "keyDown",
      key: "a",
      code: "KeyA",
      modifiers: 0,
      windowsVirtualKeyCode: 65,
      text: "a",
      unmodifiedText: "a",
    },
  );
  // Ctrl+A selects instead of typing an "a".
  assert.equal(
    keyEvent({ action: "down", key: "a", code: "KeyA", text: "", modifiers: 2 }).type,
    "rawKeyDown",
  );
  const enter = keyEvent({
    action: "down",
    key: "Enter",
    code: "Enter",
    text: "",
    modifiers: 0,
  });
  assert.equal(enter.windowsVirtualKeyCode, 13);
  // With text it must be keyDown: Chromium ignores the text of a rawKeyDown.
  assert.equal(enter.type, "keyDown");
  assert.equal(enter.text, "\r");
  for (const event of [
    enter,
    keyEvent({ action: "down", key: "a", code: "KeyA", modifiers: 0 }),
  ])
    assert.ok(event.type === "keyDown" || !event.text);
  assert.equal(
    keyEvent({
      action: "down",
      key: "ArrowDown",
      code: "ArrowDown",
      text: "",
      modifiers: 0,
    }).windowsVirtualKeyCode,
    40,
  );
  assert.deepEqual(
    keyEvent({ action: "up", key: "a", code: "KeyA", text: "", modifiers: 0 }),
    {
      type: "keyUp",
      key: "a",
      code: "KeyA",
      modifiers: 0,
      windowsVirtualKeyCode: 65,
    },
  );
});

test("editing shortcuts name their command on macOS, on the key's press only", () => {
  assert.deepEqual(editCommands("a", 4, "darwin"), ["selectAll"]);
  assert.deepEqual(editCommands("Z", 12, "darwin"), ["redo"]);
  assert.deepEqual(editCommands("z", 4, "darwin"), ["undo"]);
  assert.equal(editCommands("a", 2, "darwin"), null);
  assert.equal(editCommands("a", 12, "darwin"), null);
  assert.equal(editCommands("a", 2, "linux"), null);
  assert.equal(editCommands("a", 4, "linux"), null);
  // No clipboard command, and paste never: it would hand a page the host's clipboard.
  for (const key of ["c", "x", "v", "C", "X", "V"])
    for (const modifiers of [2, 4, 6, 10, 12])
      for (const platform of ["darwin", "linux"])
        assert.equal(editCommands(key, modifiers, platform), null, `${key} ${modifiers}`);
  assert.equal(editCommands("v", 4, "darwin", { clipboard: true }), null);
  assert.deepEqual(editCommands("c", 4, "darwin", { clipboard: true }), ["copy"]);
  assert.deepEqual(editCommands("X", 4, "darwin", { clipboard: true }), ["cut"]);
  assert.equal(editCommands("c", 4, "linux", { clipboard: true }), null);
  const command = { key: "a", code: "KeyA", text: "", modifiers: 4 };
  const commands = ["selectAll"];
  assert.deepEqual(keyEvent({ ...command, action: "down", commands }).commands, commands);
  assert.equal("commands" in keyEvent({ ...command, action: "up", commands }), false);
  assert.equal("commands" in keyEvent({ ...command, action: "down" }), false);
});

test("the shortcuts that use a clipboard are known on every platform", () => {
  for (const platform of ["darwin", "linux", "win32"]) {
    for (const key of ["c", "x", "v", "C", "X", "V"])
      for (const modifiers of [2, 4, 6, 10, 12, 3, 5, 15])
        assert.equal(
          clipboardShortcut(key, modifiers, platform),
          true,
          `${key} ${modifiers}`,
        );
    for (const [key, modifiers] of [
      ["c", 0],
      ["v", 8],
      ["x", 1],
      ["a", 4],
      ["z", 12],
      ["Delete", 0],
      ["Enter", 2],
    ])
      assert.equal(
        clipboardShortcut(key, modifiers, platform),
        false,
        `${key} ${modifiers}`,
      );
  }
  // Chromium's own bindings outside macOS: Shift+Delete cuts, Insert copies and pastes.
  assert.equal(clipboardShortcut("Delete", 8, "linux"), true);
  assert.equal(clipboardShortcut("Insert", 8, "linux"), true);
  assert.equal(clipboardShortcut("Insert", 2, "win32"), true);
  assert.equal(clipboardShortcut("Delete", 8, "darwin"), false);
});

test("the owner's editing shortcuts carry their command where the host needs it", () => {
  const commandsOf = (key, modifiers, action, platform) =>
    inputCalls(
      validateInput({ type: "key", action, key, code: "", modifiers }),
      metrics,
      platform,
    )[0][1].commands?.[0];
  for (const [key, modifiers, command] of [
    ["a", 4, "selectAll"],
    ["z", 4, "undo"],
    ["Z", 12, "redo"],
    // The clipboard there is the owner's own.
    ["c", 4, "copy"],
    ["x", 4, "cut"],
    // A paste comes as text from the owner's browser, never as a command.
    ["v", 4, undefined],
    ["a", 2, undefined],
    ["a", 0, undefined],
  ]) {
    assert.equal(commandsOf(key, modifiers, "down", "darwin"), command, key);
    assert.equal(commandsOf(key, modifiers, "up", "darwin"), undefined, key);
    // Elsewhere Chromium's own key bindings act.
    assert.equal(commandsOf(key, modifiers, "down", "linux"), undefined, key);
  }
  assert.deepEqual(inputCalls(validateInput({ type: "paste", text: "p" }), metrics), [
    ["Input.insertText", { text: "p" }],
  ]);
});

test("commands become the CDP calls for the shown tab", () => {
  const click = validateInput({
    type: "pointer",
    action: "down",
    x: 0.5,
    y: 0.5,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  assert.deepEqual(inputCalls(click, metrics), [
    [
      "Input.dispatchMouseEvent",
      {
        type: "mousePressed",
        x: 640,
        y: 400,
        button: "left",
        buttons: 1,
        clickCount: 1,
        modifiers: 0,
      },
    ],
  ]);
  assert.deepEqual(
    inputCalls(validateInput({ type: "wheel", x: 0, y: 0, deltaY: 120 }), metrics),
    [
      [
        "Input.dispatchMouseEvent",
        { type: "mouseWheel", x: 0, y: 0, deltaX: 0, deltaY: 120, modifiers: 0 },
      ],
    ],
  );
  assert.deepEqual(
    inputCalls(validateInput({ type: "text", text: "Grüße 日本" }), null),
    [["Input.insertText", { text: "Grüße 日本" }]],
  );
  assert.deepEqual(inputCalls(click, null), []);
});

test("the CDP channel connects only to its own loopback browser endpoint", async () => {
  const answer = (webSocketDebuggerUrl) => async () => ({
    json: async () => ({ webSocketDebuggerUrl }),
  });
  for (const url of [
    "ws://evil.example:4321/devtools/browser/x",
    "ws://127.0.0.1:9999/devtools/browser/x",
    "ws://127.0.0.1:4321/devtools/page/x",
    "wss://127.0.0.1:4321/devtools/browser/x",
  ])
    await assert.rejects(new CdpInput(4321, { fetch: answer(url) }).connect(), {
      message: "cdp endpoint",
    });
  // Handed back: nothing queued or new is sent any more.
  const channel = new CdpInput(4321, {
    fetch: answer("ws://127.0.0.1:4321/devtools/browser/x"),
  });
  channel.close();
  await assert.rejects(channel.dispatch("T", [["Input.insertText", { text: "x" }]]), {
    message: "closed",
  });
  await assert.rejects(channel.connect(), { message: "closed" });
});

test("the shortcut key of the owner's computer becomes the one of the browser's", () => {
  // `primary`: the owner held the shortcut modifier of their own computer (Control on
  // Windows and Linux, Command on a Mac), as their browser says.
  const sent = (
    modifiers,
    platform,
    { key = "a", primary = true, action = "down" } = {},
  ) =>
    inputCalls(
      validateInput({ type: "key", action, key, code: "KeyA", modifiers, primary }),
      metrics,
      platform,
    )[0][1];
  // Control+A from Windows or Linux, in a browser on a Mac: Command+A, with its command.
  assert.deepEqual(
    [sent(2, "darwin").modifiers, sent(2, "darwin").commands],
    [4, ["selectAll"]],
  );
  assert.deepEqual([sent(2, "darwin", { action: "up" }).modifiers], [4]);
  assert.deepEqual(sent(10, "darwin", { key: "Z" }).commands, ["redo"]);
  assert.equal(sent(10, "darwin", { key: "Z" }).modifiers, 12);
  assert.deepEqual(sent(2, "darwin", { key: "c" }).commands, ["copy"]);
  assert.deepEqual(sent(2, "darwin", { key: "x" }).commands, ["cut"]);
  // Alt stays held.
  assert.equal(sent(3, "darwin").modifiers, 5);
  // Command+A from a Mac, in a browser on Linux: Control+A.
  assert.deepEqual(
    [sent(4, "linux").modifiers, sent(4, "linux").commands],
    [2, undefined],
  );
  // The same computer on both sides: as it was.
  assert.deepEqual(
    [sent(4, "darwin").modifiers, sent(4, "darwin").commands],
    [4, ["selectAll"]],
  );
  assert.equal(sent(2, "linux").modifiers, 2);
  // Not the owner's shortcut modifier (Control on a Mac): the key as it was pressed.
  const plain = sent(2, "darwin", { primary: false });
  assert.deepEqual([plain.modifiers, plain.commands], [2, undefined]);
  // Only a boolean, only with Control or Meta, and never both at once.
  const kept = (command) => validateInput({ type: "key", action: "down", ...command });
  assert.equal(kept({ key: "a", modifiers: 2, primary: true }).primary, true);
  assert.equal("primary" in kept({ key: "a", modifiers: 2 }), false);
  assert.equal("primary" in kept({ key: "a", modifiers: 2, primary: "yes" }), false);
  assert.equal("primary" in kept({ key: "a", modifiers: 8, primary: true }), false);
  assert.equal("primary" in kept({ key: "a", modifiers: 6, primary: true }), false);
});
