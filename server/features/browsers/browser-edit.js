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
// Whether a node has the focus. Keys and typed text go to whatever has it.
const HELD = `(node) => {
  let active = node.ownerDocument.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement)
    active = active.shadowRoot.activeElement;
  return !!active && (active === node || node.contains(active));
}`;
// Gives the focus to the field of an element that is not the field itself (a group
// around one input). Once, at the start: a page that moves the focus away afterwards
// keeps it, and the field is then not typed into.
const AIM = `function () {
  const node = (${FIELD}).call(this);
  if (node && !(${HELD})(node)) node.focus();
}`;
// Whether the field has the focus.
const HOLDS = `function () {
  const node = (${FIELD}).call(this) || (this.nodeType === 1 ? this : this.parentElement);
  return !!node && (${HELD})(node);
}`;
// Selects all that the field holds; answers what kind of field it is.
const SELECT = `function () {
  const node = (${FIELD}).call(this);
  if (!node) return "none";
  // The keys that follow go to whatever has the focus: it must be this field.
  if (!(${HELD})(node)) return "unfocused";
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

// Watches where typed text goes: answers "unfocused" when the field does not have the
// focus, else an object whose end() says where the text went: "field", "elsewhere"
// (the focus moved, and another element took it) or "none" (nothing took it: a
// read-only field, a button). It compares what the field holds before and after and
// counts the page's own insert events, inside the page: what a field holds never
// leaves it.
const WATCH = `function () {
  const node = (${FIELD}).call(this) || (this.nodeType === 1 ? this : this.parentElement);
  if (!node || !(${HELD})(node)) return "unfocused";
  const holds = () =>
    (${PLAIN})(node) ? node.value : (node.innerText ?? node.textContent ?? "");
  const before = holds();
  const view = node.ownerDocument.defaultView;
  let inside = 0, outside = 0;
  const seen = (event) => {
    if (!/^insert/.test(event.inputType || "")) return;
    const target = event.composedPath()[0];
    if (target === node || (target && target.nodeType && node.contains(target))) inside++;
    else outside++;
  };
  view.addEventListener("beforeinput", seen, true);
  return {
    end() {
      view.removeEventListener("beforeinput", seen, true);
      // An input shows at once what it took; an editor may render it later, and
      // is taken at its word that the text was meant for it.
      if (holds() !== before) return "field";
      if (inside && node.isContentEditable) return "field";
      return outside ? "elsewhere" : "none";
    },
  };
}`;

// Types `text` into the field of node `backendNodeId`, and resolves where it went:
// "field", "unfocused" (nothing was typed), "elsewhere" or "none".
async function typeInto(page, backendNodeId, text) {
  const { object } = await onNode(page, "DOM.resolveNode", { backendNodeId });
  if (!object?.objectId) throw refusal("BROWSER_ELEMENT_STALE");
  const release = (objectId) =>
    (page.after ?? page).send("Runtime.releaseObject", { objectId }).catch(() => {});
  let watcher;
  try {
    const { result, exceptionDetails } = await page.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: WATCH,
      returnByValue: false,
    });
    if (exceptionDetails) throw refusal("BROWSER_CDP_FAILED");
    if (!result?.objectId) return "unfocused";
    watcher = result.objectId;
    await page.send("Input.insertText", { text });
    const end = await page.send("Runtime.callFunctionOn", {
      objectId: watcher,
      functionDeclaration: "function () { return this.end(); }",
      returnByValue: true,
    });
    watcher = undefined;
    release(result.objectId);
    const went = end?.result?.value;
    return ["field", "elsewhere", "none"].includes(went) ? went : "none";
  } finally {
    // A call that ended in between: the page's listener is taken away all the same.
    if (watcher) {
      (page.after ?? page)
        .send("Runtime.callFunctionOn", {
          objectId: watcher,
          functionDeclaration: "function () { this.end(); }",
        })
        .catch(() => {})
        .finally(() => release(watcher));
    }
    release(object.objectId);
  }
}

const NO_CLIPBOARD =
  "Clipboard shortcuts (copy, cut, paste) are not available: they would use the owner's clipboard. To replace a field's text, use browser_type with clear.";
const ENTER = { key: "Enter", code: "Enter", text: "", modifiers: 0 };
const BACKSPACE = { key: "Backspace", code: "Backspace", text: "", modifiers: 0 };
const DELETE = { key: "Delete", code: "Delete", text: "", modifiers: 0 };

async function press(page, command) {
  const key = (send, action) =>
    send("Input.dispatchKeyEvent", keyEvent({ ...command, action }));
  const before = page.sent;
  try {
    await key(page.send, "down");
    await key(page.send, "up");
  } finally {
    // A call that ended with the key down (a dialog the key opened, the call's time):
    // the key is let go all the same, after the dialog when there is one, so that no
    // key stays held in the page. Only when the key down went to the page and the key
    // up did not: a refused key is not held, and a key up that itself opened the
    // dialog arrived.
    if (page.sent - before === 1) key(page.after.input, "up");
  }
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
  // Before anything else: an empty field that takes no focus takes no text either.
  if (kind === "unfocused") return "unfocused";
  if (await empties(page, backendNodeId, { ...limits, emptyMs: 0 }, signal))
    return "empty";
  // The focus is asked for again right before every key: a page may have moved it.
  const held = async () => (await onElement(page, backendNodeId, HOLDS)) === true;
  if (!(await held())) return "unfocused";
  await press(page, BACKSPACE);
  if (await empties(page, backendNodeId, limits, signal)) return "empty";
  // The editing commands, for an editor that did not take the selection made for it.
  if ((await onElement(page, backendNodeId, SELECT)) === "unfocused") return "unfocused";
  await press(page, selectAll(platform));
  if (!(await held())) return "unfocused";
  await press(page, DELETE);
  if (await empties(page, backendNodeId, limits, signal)) return "empty";
  if (kind !== "field") return "full";
  await onElement(page, backendNodeId, SET_EMPTY);
  return (await empties(page, backendNodeId, limits, signal)) ? "empty" : "full";
}

const NOT_TYPED = {
  unfocused:
    "The field does not have the focus (it may be disabled or hidden, or the page moved the focus away), so nothing was typed. Look at it with browser_snapshot.",
  elsewhere:
    "The field lost the focus while typing: the page moved it, and the text went to another element. Look at the page with browser_snapshot.",
  none: "The element took no text (it may be read-only, or not a field one types into). Look at it with browser_snapshot.",
};
const NOT_SUBMITTED =
  "The field no longer had the focus after typing, so Enter was not pressed.";
const NOT_CLEARED = {
  full: "The field still holds text after emptying it (it may be read-only, or not a field one types into), so nothing was typed. Look at it with browser_snapshot or browser_text.",
  unfocused:
    "The field does not have the focus (it may be disabled or hidden, or the page moved the focus away), so nothing was typed. Look at it with browser_snapshot.",
};

export const editActions = Object.freeze({
  async type(input, call) {
    if (input.clear && input.element === undefined)
      throw refusal("BROWSER_INPUT_INVALID", {
        detail: "clear needs an element number: name the field to empty.",
      });
    if (input.element === undefined) {
      // No field named: the text goes to whatever has the focus.
      const page = await call.page(await call.tab());
      await page.send("Input.insertText", { text: input.text });
      if (input.submit) await press(page, ENTER);
      return { typed: input.text.length };
    }
    const { page, backendNodeId } = await call.element(input.element);
    await onNode(page, "DOM.focus", { backendNodeId });
    await onElement(page, backendNodeId, AIM);
    if (input.clear) {
      const state = await clear(page, backendNodeId, {
        limits: call.limits.clear ?? CLEAR_LIMITS,
        signal: call.signal,
        platform: call.platform,
      });
      if (state !== "empty")
        return { typed: 0, cleared: false, note: NOT_CLEARED[state] };
    }
    const cleared = input.clear && { cleared: true };
    // Typed is text the named field took: the focus is asked for right before, and
    // where the text went right after.
    const went = await typeInto(page, backendNodeId, input.text);
    if (went !== "field") return { typed: 0, ...cleared, note: NOT_TYPED[went] };
    if (input.submit) {
      if ((await onElement(page, backendNodeId, HOLDS)) !== true)
        return { typed: input.text.length, ...cleared, note: NOT_SUBMITTED };
      await press(page, ENTER);
    }
    return { typed: input.text.length, ...cleared };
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
