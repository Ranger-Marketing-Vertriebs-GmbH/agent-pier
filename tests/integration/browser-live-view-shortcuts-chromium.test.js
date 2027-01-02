import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";
import {
  inputCalls,
  validateInput,
} from "../../server/features/assistants/browser-input.js";

// The owner's editing shortcuts in the live view, as the CDP calls the view's input
// makes of them (inputCalls), in a real Chromium: select all, undo, redo and cut. On
// macOS a key sent over CDP skips the system's translation of Command+A into an
// editing command, so the call has to name it.

const { browser, skip } = await sessionTestBrowser("the live view shortcut test");

const page = `<!doctype html><html><head><title>Fields</title></head><body>
<label>Title <input id="title" value="Old title"></label>
<label>Notes <textarea id="notes">Old notes</textarea></label></body></html>`;

test(
  "the owner's editing shortcuts act on the page",
  { skip, timeout: 60000 },
  async (t) => {
    const {
      base,
      run,
      process: launched,
    } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page },
    });
    await run("open", { url: `${base}/` });
    const snapshot = await run("snapshot");
    const title = numberOf(snapshot, /textbox "Title"/);
    const notes = numberOf(snapshot, /textbox "Notes"/);
    const textOf = async (element) => (await run("text", { element })).text;
    // The view's channel: one session on the shown tab.
    const pipe = launched.pipe();
    const { targetInfos } = await pipe.send("Target.getTargets");
    const { targetId } = targetInfos.find((info) => info.type === "page");
    const { sessionId } = await pipe.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const owner = async (command) => {
      for (const [method, params] of inputCalls(validateInput(command), null))
        await pipe.send(method, params, sessionId);
    };
    const press = async (key, code, modifiers = 0) => {
      await owner({ type: "key", action: "down", key, code, modifiers });
      await owner({ type: "key", action: "up", key, code, modifiers });
    };
    // The shortcut modifier of the browser's host: Command on macOS, else Control.
    const mac = process.platform === "darwin";
    const primary = mac ? 4 : 2;

    // Select all, then typing replaces the selection.
    await run("click", { element: title });
    await press("a", "KeyA", primary);
    await owner({ type: "text", text: "New title" });
    assert.equal(await textOf(title), "New title");
    // Undo and redo.
    await press("z", "KeyZ", primary);
    assert.equal(await textOf(title), "Old title");
    await press("z", "KeyZ", primary | 8);
    assert.equal(await textOf(title), "New title");
    // Select all and Backspace empties the field.
    await press("a", "KeyA", primary);
    await press("Backspace", "Backspace");
    assert.equal(await textOf(title), "");
    // A paste arrives as the owner's text, whatever the host's clipboard holds.
    await owner({ type: "paste", text: "Pasted" });
    assert.equal(await textOf(title), "Pasted");
    // From a computer with the other shortcut modifier (Control on Windows and Linux,
    // Command on a Mac), marked as the owner's shortcut: it acts all the same.
    const foreign = mac ? 2 : 4;
    const pressForeign = async (key, code, more = 0) => {
      for (const action of ["down", "up"])
        await owner({
          type: "key",
          action,
          key,
          code,
          modifiers: foreign | more,
          primary: true,
        });
    };
    await pressForeign("a", "KeyA");
    await owner({ type: "text", text: "From afar" });
    assert.equal(await textOf(title), "From afar");
    await pressForeign("z", "KeyZ");
    assert.equal(await textOf(title), "Pasted");
    await pressForeign("z", "KeyZ", 8);
    assert.equal(await textOf(title), "From afar");
    // Unmarked, the other modifier is the key it is: nothing is selected, and the
    // text that follows is added.
    await press("a", "KeyA", foreign);
    await owner({ type: "text", text: "!" });
    assert.match(await textOf(title), /^!?From afar!?$|^From! afar$/);
    // Cut takes the selection away. Only where a headless browser is known to keep a
    // clipboard of its own, so that the test never writes to a real one.
    if (mac) {
      await run("click", { element: notes });
      await press("a", "KeyA", primary);
      await press("x", "KeyX", primary);
      assert.equal(await textOf(notes), "");
    }
  },
);
