import {
  clipboardShortcut,
  editCommands,
  keyEvent,
} from "../assistants/browser-input.js";
import { onElement, onNode, pause, refusal } from "./browser-page.js";
import { MODIFIERS } from "./browser-tool-schemas.js";

/*
 * `type` and `key`: text and keys into the current tab's page.
 *
 * Typing goes in as text (`Input.insertText`), whatever field it is, password fields
 * included.
 *
 * `clear` empties the field as a user would, so that an editor that keeps its own
 * model (and renders the page from it) takes part: everything in the field is
 * selected and Backspace is pressed, which the page sees as one deletion of the
 * selection. Setting the field's text from outside is not enough there: such an
 * editor puts its own text back. After that the field is looked at: when it still
 * holds text, the same is tried by the editing commands (select all, delete), and for
 * a plain input by setting its value. A field that is still not empty is not typed
 * into, and the answer says so (`cleared: false`) instead of reporting success.
 * Keys go to whatever has the focus: they are sent only when that is the field, and
 * the select all of the second try is the platform's shortcut, with its modifier
 * held, which cannot type a character where the command is not taken.
 *
 * `key` presses one key. The platform's editing shortcuts (select all, undo, redo:
 * with Meta on macOS, Control elsewhere) are sent with the editing command they stand
 * for, without which Chromium on macOS does nothing for them (`editCommands`,
 * browser-input.js).
 *
 * `key` never touches a clipboard. A visible browser shares the clipboard of its
 * host, which is the owner's: a paste would put what the owner last copied (a
 * password, perhaps) into a page, where the session reads it and the site receives
 * it, and a copy or cut would replace it. The clipboard shortcuts are refused before
 * anything reaches the page (`clipboardShortcut`), and no such editing command is
 * ever sent.
 *
 * The functions below run in the page. They are AgentPier's own and take no
 * arguments; none answers what a field holds, only whether it is empty.
 */
/** How long a field gets to show that it is empty, and how often it is looked at. */
export const CLEAR_LIMITS = Object.freeze({ emptyMs: 500, everyMs: 50 });

// The field `this` stands for: itself, the editor it lies in, or the one field in it.
const FIELD = `function field() {
  const typed = (node) =>
    node instanceof HTMLTextAreaElement ||
    (node instanceof HTMLInputElement &&
      !["checkbox", "radio", "file", "button", "submit", "reset", "image", "hidden"].includes(node.type));
  let node = this.nodeType === 1 ? this : this.parentElement;
  if (!node) return null;
  if (typed(node)) return node;
  if (node.isContentEditable) {
    while (node.parentElement && node.parentElement.isContentEditable) node = node.parentElement;
    return node;
  }
  const inner = node.querySelectorAll('input, textarea, [contenteditable]:not([contenteditable="false"])');
  const fields = [...inner].filter((entry) => typed(entry) || entry.isContentEditable);
  return fields.length === 1 ? fields[0] : null;
}`;
// Whether a node is a field with a value of its own (an input, a textarea). Other
// elements have a value too (a list item, a button, custom elements) and are none.
const PLAIN = `(node) => node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement`;
// Selects all that the field holds; answers what kind of field it is.
const SELECT = `function () {
  const node = (${FIELD}).call(this);
  if (!node) return "none";
  node.focus();
  // The keys that follow go to whatever has the focus: it must be this field.
  let active = document.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement)
    active = active.shadowRoot.activeElement;
  if (!active || (active !== node && !node.contains(active))) return "unfocused";
  if ((${PLAIN})(node)) {
    node.select();
    return "field";
  }
  getSelection().selectAllChildren(node);
  return "editor";
}`;
// Whether the field holds nothing (spaces and the marks of an empty line aside).
const EMPTY = `function () {
  const node = (${FIELD}).call(this);
  if (!node) return false;
  if ((${PLAIN})(node)) return node.value === "";
  return (node.innerText ?? node.textContent ?? "").replace(/[\\s\\u200b\\ufeff]/g, "") === "";
}`;
// Empties a plain field by its own value, as the browser sets it, and tells the page.
const SET_EMPTY = `function () {
  const node = (${FIELD}).call(this);
  if (!node || !(${PLAIN})(node) || node.readOnly || node.disabled) return;
  const kind = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(kind.prototype, "value").set.call(node, "");
  node.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "deleteContentBackward" }));
  node.dispatchEvent(new Event("change", { bubbles: true }));
}`;

const NO_CLIPBOARD =
  "Clipboard shortcuts (copy, cut, paste) are not available: they would use the owner's clipboard. To replace a field's text, use browser_type with clear.";
const ENTER = { key: "Enter", code: "Enter", text: "", modifiers: 0 };
const BACKSPACE = { key: "Backspace", code: "Backspace", text: "", modifiers: 0 };
const DELETE = { key: "Delete", code: "Delete", text: "", modifiers: 0 };

async function press(page, command) {
  await page.send("Input.dispatchKeyEvent", keyEvent({ ...command, action: "down" }));
  await page.send("Input.dispatchKeyEvent", keyEvent({ ...command, action: "up" }));
}

// Whether the field shows itself empty within the time an editor takes to render.
async function empties(page, backendNodeId, limits, signal) {
  for (const end = Date.now() + limits.emptyMs; ;) {
    if ((await onElement(page, backendNodeId, EMPTY)) === true) return true;
    if (Date.now() >= end || signal?.aborted) return false;
    await pause(limits.everyMs, signal);
  }
}

// The platform's shortcut for select all: with a modifier held, so that no character
// can come of it where the editing command is not taken.
const selectAll = (platform) => {
  const modifiers = platform === "darwin" ? 4 : 2;
  const commands = editCommands("a", modifiers, platform);
  return { key: "a", code: "KeyA", text: "", modifiers, ...(commands && { commands }) };
};

/*
 * Empties the field of node `backendNodeId`; resolves "empty", "unfocused" (the field
 * did not take the focus, so no key was sent: it would have gone elsewhere) or "full".
 */
async function clear(page, backendNodeId, { limits, signal, platform }) {
  const kind = await onElement(page, backendNodeId, SELECT);
  if (kind === "none") return "full";
  if (await empties(page, backendNodeId, { ...limits, emptyMs: 0 }, signal))
    return "empty";
  if (kind === "unfocused") return "unfocused";
  await press(page, BACKSPACE);
  if (await empties(page, backendNodeId, limits, signal)) return "empty";
  // The editing commands, for an editor that did not take the selection made for it.
  if ((await onElement(page, backendNodeId, SELECT)) === "unfocused") return "unfocused";
  await press(page, selectAll(platform));
  await press(page, DELETE);
  if (await empties(page, backendNodeId, limits, signal)) return "empty";
  if (kind !== "field") return "full";
  await onElement(page, backendNodeId, SET_EMPTY);
  return (await empties(page, backendNodeId, limits, signal)) ? "empty" : "full";
}

const NOT_CLEARED = {
  full: "The field still holds text after emptying it (it may be read-only, or not a field one types into), so nothing was typed. Look at it with browser_snapshot or browser_text.",
  unfocused:
    "The field did not take the focus (it may be disabled or hidden), so no key was sent and nothing was typed. Look at it with browser_snapshot.",
};

export const editActions = Object.freeze({
  async type(input, call) {
    if (input.clear && input.element === undefined)
      throw refusal("BROWSER_INPUT_INVALID", {
        detail: "clear needs an element number: name the field to empty.",
      });
    let page;
    if (input.element !== undefined) {
      const found = await call.element(input.element);
      page = found.page;
      await onNode(page, "DOM.focus", { backendNodeId: found.backendNodeId });
      if (input.clear) {
        const state = await clear(page, found.backendNodeId, {
          limits: call.limits.clear ?? CLEAR_LIMITS,
          signal: call.signal,
          platform: call.platform,
        });
        if (state !== "empty")
          return { typed: 0, cleared: false, note: NOT_CLEARED[state] };
      }
    } else page = await call.page(await call.tab());
    await page.send("Input.insertText", { text: input.text });
    if (input.submit) await press(page, ENTER);
    return { typed: input.text.length, ...(input.clear && { cleared: true }) };
  },

  async key(input, call) {
    const key = input.key === "Space" ? " " : input.key;
    const modifiers = (input.modifiers ?? []).reduce(
      (sum, name) => sum | MODIFIERS[name],
      0,
    );
    if (clipboardShortcut(key, modifiers, call.platform))
      throw refusal("BROWSER_INPUT_INVALID", { detail: NO_CLIPBOARD });
    const page = await call.page(await call.tab());
    const code =
      input.key === "Space"
        ? "Space"
        : /^[a-z]$/i.test(key)
          ? `Key${key.toUpperCase()}`
          : /^[0-9]$/.test(key)
            ? `Digit${key}`
            : key.length > 1
              ? key
              : "";
    const commands = editCommands(key, modifiers, call.platform);
    await press(page, { key, code, text: "", modifiers, ...(commands && { commands }) });
    return { pressed: input.key };
  },
});
