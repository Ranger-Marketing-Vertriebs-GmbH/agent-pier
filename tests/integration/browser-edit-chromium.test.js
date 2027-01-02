import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";

// Emptying and replacing what a field holds, in the fields real sites use: a plain
// input, a textarea, a contenteditable, and an editor that keeps its own model and
// renders the DOM from it (as Lexical and Draft.js do). And the platform's editing
// shortcuts, which on macOS only work when Chromium is told the editing command.

const { browser, skip } = await sessionTestBrowser("the session browser editing test");

// The editor: its text lives in `model`; every input is cancelled, applied to the
// model and rendered; a change of the DOM that did not come from the model is undone.
const page = `<!doctype html><html><head><title>Editor</title></head><body>
<label>Title <input id="title" value="Old title"></label>
<label>Controlled <input id="controlled" value="Old state"></label>
<label>Notes <textarea id="notes">Old notes
on two lines</textarea></label>
<div id="plain" contenteditable="true" role="textbox" aria-label="Plain">Old <b>rich</b> text</div>
<div id="editor" contenteditable="true" role="textbox" aria-label="Description"></div>
<label>Locked <input id="locked" value="Fixed" readonly></label>
<p id="out"></p>
<script>
const editor = document.getElementById("editor");
let model = "Old description";
let rendering = false;
function render(caret) {
  rendering = true;
  editor.textContent = "";
  const line = document.createElement("p");
  line.append(model ? document.createTextNode(model) : document.createElement("br"));
  editor.append(line);
  const range = document.createRange();
  if (model) range.setStart(line.firstChild, Math.min(caret, model.length));
  else range.setStart(line, 0);
  range.collapse(true);
  const selection = getSelection();
  if (document.activeElement === editor) {
    selection.removeAllRanges();
    selection.addRange(range);
  }
  document.getElementById("out").textContent = "model=[" + model + "]";
  observer.takeRecords();
  rendering = false;
}
// Where a DOM position lies in the model.
function offsetOf(node, offset) {
  if (node.nodeType === 3) return offset;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.setEnd(node, offset);
  return range.toString().length;
}
editor.addEventListener("beforeinput", (event) => {
  event.preventDefault();
  const [target] = event.getTargetRanges();
  if (!target) return;
  let start = offsetOf(target.startContainer, target.startOffset);
  const end = offsetOf(target.endContainer, target.endOffset);
  if (start === end && event.inputType === "deleteContentBackward") start = Math.max(0, start - 1);
  const text = event.inputType.startsWith("insert") ? (event.data ?? "") : "";
  model = model.slice(0, start) + text + model.slice(end);
  render(start + text.length);
});
const observer = new MutationObserver(() => {
  if (!rendering) render(model.length);
});
observer.observe(editor, { childList: true, characterData: true, subtree: true });
render(0);
// A field whose value a framework holds: it is put back unless an input event told.
const controlled = document.getElementById("controlled");
let state = controlled.value;
controlled.addEventListener("input", () => { state = controlled.value; });
setInterval(() => { if (controlled.value !== state) controlled.value = state; }, 20);
</script></body></html>`;

test(
  "type with clear replaces what a field holds, also in an editor with its own model",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page },
    });
    await run("open", { url: `${base}/` });
    const snapshot = await run("snapshot");
    const field = (name) => numberOf(snapshot, new RegExp(`textbox "${name}"`));
    const textOf = async (name) => (await run("text", { element: field(name) })).text;

    for (const [name, typed] of [
      ["Title", "New title"],
      ["Controlled", "New state"],
      ["Notes", "New notes"],
      ["Plain", "New plain text"],
      ["Description", "New description"],
    ]) {
      assert.deepEqual(
        await run("type", { element: field(name), text: typed, clear: true }),
        { typed: typed.length, cleared: true },
        name,
      );
      assert.equal((await textOf(name)).trim(), typed, name);
    }
    // The editor's own model holds the new text, not only its DOM.
    assert.equal(
      (await run("text", { contains: "model=[New description]" })).found,
      true,
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await textOf("Controlled"), "New state");

    // A field that cannot be emptied: the answer says so, and nothing is typed.
    const locked = await run("type", {
      element: field("Locked"),
      text: "x",
      clear: true,
    });
    assert.equal(locked.typed, 0);
    assert.equal(locked.cleared, false);
    assert.match(locked.note, /still holds/);
    assert.equal(await textOf("Locked"), "Fixed");

    // Without clear the text goes in at the caret, as before.
    assert.deepEqual(await run("type", { element: field("Title"), text: "!" }), {
      typed: 1,
    });
  },
);

test(
  "the editing shortcuts select, undo and redo in fields and editors",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": page },
    });
    await run("open", { url: `${base}/` });
    const snapshot = await run("snapshot");
    const field = (name) => numberOf(snapshot, new RegExp(`textbox "${name}"`));
    const textOf = async (name) => (await run("text", { element: field(name) })).text;
    // The platform's shortcut modifier: Command on macOS, Control elsewhere.
    const primary = process.platform === "darwin" ? "Meta" : "Control";

    // Select all, then typing replaces the selection; undo and redo take it back
    // and bring it again.
    await run("click", { element: field("Title") });
    await run("key", { key: "a", modifiers: [primary] });
    await run("type", { text: "Typed over Title" });
    assert.equal(await textOf("Title"), "Typed over Title");
    await run("key", { key: "z", modifiers: [primary] });
    assert.equal(await textOf("Title"), "Old title");
    await run("key", { key: "z", modifiers: [primary, "Shift"] });
    assert.equal(await textOf("Title"), "Typed over Title");
    // The same selection in a contenteditable and in the editor with its own model.
    for (const name of ["Plain", "Description"]) {
      await run("click", { element: field(name) });
      await run("key", { key: "a", modifiers: [primary] });
      await run("type", { text: `Typed over ${name}` });
      assert.equal((await textOf(name)).trim(), `Typed over ${name}`, name);
    }
    // The clipboard shortcuts are refused and nothing reaches the page: a visible
    // browser shares its host's clipboard, which is the owner's.
    await run("click", { element: field("Title") });
    await run("key", { key: "a", modifiers: [primary] });
    for (const modifier of ["Meta", "Control"])
      for (const key of ["c", "x", "v", "V"])
        await assert.rejects(
          run("key", { key, modifiers: [modifier] }),
          { code: "BROWSER_INPUT_INVALID" },
          `${modifier}+${key}`,
        );
    assert.equal(await textOf("Title"), "Typed over Title");
    await run("click", { element: field("Title") });
    // Select all and Backspace empties a field.
    await run("key", { key: "a", modifiers: [primary] });
    await run("key", { key: "Backspace" });
    assert.equal(await textOf("Title"), "");
  },
);
