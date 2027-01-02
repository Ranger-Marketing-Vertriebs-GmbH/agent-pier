import test from "node:test";
import assert from "node:assert/strict";
import { sessionTestBrowser } from "../helpers/session-test-browser.js";
import { numberOf, sessionBrowserPages } from "../helpers/session-browser-pages.js";
import { pagesOf } from "../../server/features/browsers/browser-page.js";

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

// Fields that are not what they seem: an editable list item (which has a `value` of
// its own), an editor that refuses Backspace, one that refuses every deletion, and
// fields that take no focus, in a page with keyboard shortcuts of its own.
const odd = `<!doctype html><html><head><title>Odd</title></head><body>
<ul><li id="item" contenteditable="true" role="textbox" aria-label="Item">Old item</li></ul>
<div id="forward" contenteditable="true" role="textbox" aria-label="Forward">Old forward</div>
<div id="stubborn" contenteditable="true" role="textbox" aria-label="Stubborn">Old stubborn</div>
<div tabindex="0" role="group" aria-label="Disabled card"><input value="Off" disabled></div>
<div tabindex="0" role="group" aria-label="Hidden card"><input value="Unseen" style="display:none"></div>
<div tabindex="0" role="group" aria-label="Inert card"><div inert><input value="Inert text"></div></div>
<label>Ready <input id="ready" value="Ready text"></label>
<script>
document.getElementById("forward").addEventListener("beforeinput", (event) => {
  if (event.inputType === "deleteContentBackward") event.preventDefault();
});
document.getElementById("stubborn").addEventListener("beforeinput", (event) => {
  if (event.inputType.startsWith("delete")) event.preventDefault();
});
// The app's own shortcuts: a key pressed outside a field acts on the page.
document.addEventListener("keydown", (event) => {
  if (!event.target.matches("input, [contenteditable]")) document.title += " " + event.key;
});
</script></body></html>`;

test(
  "clear sends keys only into the field it names, and never a character",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": odd },
    });
    await run("open", { url: `${base}/` });
    const snapshot = await run("snapshot");
    const field = (name) => numberOf(snapshot, new RegExp(`textbox "${name}"`));
    const holds = async (name) =>
      (await run("text", { element: field(name) })).text.trim();

    // An editable list item is an editor, not a field with a value.
    assert.deepEqual(
      await run("type", { element: field("Item"), text: "New item", clear: true }),
      {
        typed: 8,
        cleared: true,
      },
    );
    assert.equal(await holds("Item"), "New item");

    // An editor that refuses Backspace is emptied the other way, by select all and
    // Delete: no character is typed on the way.
    assert.deepEqual(
      await run("type", { element: field("Forward"), text: "New forward", clear: true }),
      { typed: 11, cleared: true },
    );
    assert.equal(await holds("Forward"), "New forward");
    // One that refuses every deletion keeps exactly what it held.
    const stubborn = await run("type", {
      element: field("Stubborn"),
      text: "x",
      clear: true,
    });
    assert.deepEqual([stubborn.typed, stubborn.cleared], [0, false]);
    assert.equal(await holds("Stubborn"), "Old stubborn");

    // A field that takes no focus gets no keys: they would go to what has the focus
    // instead, here a card of the page with shortcuts of its own.
    for (const name of ["Disabled card", "Hidden card", "Inert card"]) {
      const answer = await run("type", {
        element: numberOf(snapshot, new RegExp(`group "${name}"`)),
        text: "x",
        clear: true,
      });
      assert.deepEqual([answer.typed, answer.cleared], [0, false], name);
      assert.match(answer.note, /focus/, name);
    }
    // The page's own shortcuts saw no key.
    assert.equal((await run("tabs")).tabs[0].title, "Odd");
    assert.equal(await holds("Ready"), "Ready text");
  },
);

// Pages that move the focus: a field that hands it on as soon as it gets it, fields
// that take none, a read-only field, and a field inside a web component.
const moving = `<!doctype html><html><head><title>Moving</title></head><body>
<label>Jumpy <input id="jumpy" value="Jumpy old" onfocus="queueMicrotask(() => document.getElementById('other').focus())"></label>
<label>Later <input id="later" value="Later old" onfocus="setTimeout(() => document.getElementById('other').focus(), 0)"></label>
<label>Other <input id="other" value="Keep me"></label>
<div tabindex="0" role="group" aria-label="Empty card"><input disabled></div>
<label>Fixed <input value="Fixed text" readonly></label>
<label>Plain <input id="plain" value="Plain old"></label>
<button>Just a button</button>
<x-field></x-field>
<script>
customElements.define("x-field", class extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: "open", delegatesFocus: true }).innerHTML =
      '<input aria-label="Shadow field" value="Shadow old">';
  }
});
document.addEventListener("keydown", (event) => {
  if (!event.composedPath()[0].matches("input")) document.title += " " + event.key;
});
</script></body></html>`;

test(
  "type puts text only into the field it names, and says when it could not",
  { skip, timeout: 120000 },
  async (t) => {
    const { base, run, process } = await sessionBrowserPages(t, {
      browser,
      routes: { "/": moving },
    });
    await run("open", { url: `${base}/` });
    // A page tells its fields of the focus only while it has the focus itself; a
    // browser in the background does not. The test's page is told that it has it.
    const tabs = pagesOf(process.pipe());
    const tab = await tabs.currentTab();
    await (
      await tabs.page(tab.targetId)
    ).send("Emulation.setFocusEmulationEnabled", { enabled: true });
    const snapshot = await run("snapshot");
    const numbered = (pattern) => numberOf(snapshot, pattern);
    const field = (name) => numbered(new RegExp(`textbox "${name}"`));
    const holds = async (name) => (await run("text", { element: field(name) })).text;
    // A field that hands the focus on: nothing is deleted or typed anywhere else.
    // (It may be emptied while it still has the focus; the answer then says so.)
    let jumpy = "Jumpy old";
    const untouched = async (label) => {
      assert.equal(await holds("Other"), "Keep me", label);
      assert.equal(await holds("Jumpy"), jumpy, label);
      assert.equal((await run("tabs")).tabs[0].title, "Moving", label);
    };
    for (const clear of [true, false]) {
      const answer = await run("type", {
        element: field("Jumpy"),
        text: "abc",
        ...(clear && { clear }),
      });
      assert.equal(answer.typed, 0, `clear ${clear}: ${JSON.stringify(answer)}`);
      assert.match(answer.note, /focus/, `clear ${clear}`);
      if (answer.cleared) jumpy = "";
      await untouched(`clear ${clear}`);
    }
    // A field that hands the focus on a moment later: whatever the moment, the answer
    // is true, and no other field is emptied.
    for (const clear of [true, false]) {
      const answer = await run("type", {
        element: field("Later"),
        text: "xyz",
        ...(clear && { clear }),
      });
      const later = await holds("Later");
      const other = await holds("Other");
      const label = `later, clear ${clear}: ${JSON.stringify(answer)} ${later} ${other}`;
      assert.equal(later.includes("xyz"), answer.typed === 3, label);
      assert.ok(answer.typed === 3 || typeof answer.note === "string", label);
      if (/another element/.test(answer.note ?? "")) {
        assert.match(other, /^(xyz)?Keep me(xyz)?$/, label);
        await run("type", { element: field("Other"), text: "Keep me", clear: true });
      } else assert.equal(other, "Keep me", label);
    }
    // An empty field that takes no focus, a read-only field and a button take no
    // text: nothing was typed, and the answer says so.
    for (const [name, element] of [
      ["Empty card", numbered(/group "Empty card"/)],
      ["Fixed", field("Fixed")],
      ["Just a button", numbered(/button "Just a button"/)],
    ])
      for (const clear of [true, false]) {
        const answer = await run("type", {
          element,
          text: "abc",
          ...(clear && { clear }),
        });
        assert.equal(
          answer.typed,
          0,
          `${name}, clear ${clear}: ${JSON.stringify(answer)}`,
        );
        assert.equal(typeof answer.note, "string", name);
        assert.notEqual(answer.cleared, true, name);
      }
    assert.equal(await holds("Fixed"), "Fixed text");
    await untouched("fields that take no text");

    // Fields that do take it: a plain one, and one inside a web component.
    assert.deepEqual(await run("type", { element: field("Plain"), text: "!" }), {
      typed: 1,
    });
    assert.match(await holds("Plain"), /^!?Plain old!?$/);
    assert.deepEqual(
      await run("type", { element: field("Plain"), text: "Plain new", clear: true }),
      { typed: 9, cleared: true },
    );
    assert.equal(await holds("Plain"), "Plain new");
    assert.deepEqual(
      await run("type", {
        element: field("Shadow field"),
        text: "Shadow new",
        clear: true,
      }),
      { typed: 10, cleared: true },
    );
    assert.equal(await holds("Shadow field"), "Shadow new");
    await untouched("the end");
  },
);
