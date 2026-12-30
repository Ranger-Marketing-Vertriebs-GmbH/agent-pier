// A held delete key on the iOS on-screen keyboard repeats only while a character stands
// before the caret. xterm's hidden textarea is empty most of the time, so iOS sent one
// keydown and stopped. A space, because it ends no word for the keyboard and does no harm
// should xterm ever send the whole field.
export const placeholder = " ";

// After about two seconds iOS deletes by word. Only `beforeinput` tells, and it follows
// only a keydown nobody prevented, so repeats bypass xterm and are answered from there.
const deleteCharacter = "\x7f";
// Ctrl+W, not Alt+Backspace: that one starts with Escape, which leaves the insert mode of
// vim and of shells with vi keys.
const deleteWord = "\x17";

export function isIosDevice({ userAgent = "", maxTouchPoints = 0 }) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  // iPadOS Safari reports a Mac; only the touch screen tells them apart.
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

/**
 * Makes a held delete key repeat in an opened terminal, by character and then by word.
 * iOS only. The first delete of a hold and every hardware key stay with xterm.
 */
export function attachDeleteRepeat(terminal) {
  const { textarea } = terminal;
  // xterm's `nowrap` collapses a lone space, and iOS then finds nothing before the caret.
  // `pre` keeps it and does not wrap either.
  textarea.style.whiteSpace = "pre";
  // xterm listens on the textarea itself; capturing on the parent comes before it.
  const parent = textarea.parentElement;
  let composing = false;
  let timer;
  // The on-screen keyboard sends a keyup between two repeats, a hardware key does not.
  let released = false;
  // The repeat between its keydown and keyup: null, "waiting" for beforeinput or "sent".
  let repeat = null;
  const fill = () => {
    if (composing) return;
    if (!textarea.value) textarea.value = placeholder;
    // The space bar's trackpad mode can move the caret in front of the placeholder.
    else if (textarea.value !== placeholder || textarea.selectionStart > 0) return;
    textarea.setSelectionRange(placeholder.length, placeholder.length);
  };
  const cancel = () => clearTimeout(timer);
  // xterm compares the textarea in a timer of its own after a keydown with keyCode 229
  // and after a composition: the refill runs behind it, or it would count as input.
  const refill = () => {
    cancel();
    timer = setTimeout(fill, 0);
  };
  const keydown = (event) => {
    const taken =
      released &&
      event.repeat &&
      event.key === "Backspace" &&
      event.keyCode !== 229 &&
      !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) &&
      !(composing || event.isComposing) &&
      textarea.selectionStart > 0;
    released = false;
    cancel();
    repeat = taken ? "waiting" : null;
    if (taken) event.stopPropagation();
  };
  const keyup = () => {
    released = true;
    repeat = null;
    refill();
  };
  const beforeInput = (event) => {
    if (!repeat || !event.inputType.startsWith("delete")) return;
    // Cancelled, the text before the caret stays and iOS keeps repeating.
    event.preventDefault();
    // iOS announces a deletion by word twice per repeat; one word is enough.
    if (repeat === "sent") return;
    repeat = "sent";
    terminal.input(
      event.inputType === "deleteWordBackward" ? deleteWord : deleteCharacter,
    );
  };
  const compositionStart = () => {
    composing = true;
    cancel();
  };
  const compositionEnd = () => {
    composing = false;
    refill();
  };
  const listeners = {
    focus: fill,
    keyup,
    beforeinput: beforeInput,
    input: refill,
    compositionstart: compositionStart,
    compositionend: compositionEnd,
  };
  for (const [type, listener] of Object.entries(listeners))
    textarea.addEventListener(type, listener);
  parent.addEventListener("keydown", keydown, true);
  // Enter, Ctrl+C and every paste send data and clear the textarea.
  const data = terminal.onData(refill);
  return () => {
    cancel();
    data.dispose();
    parent.removeEventListener("keydown", keydown, true);
    textarea.style.whiteSpace = "";
    for (const [type, listener] of Object.entries(listeners))
      textarea.removeEventListener(type, listener);
  };
}
