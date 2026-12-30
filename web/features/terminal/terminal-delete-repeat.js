// A held delete key on the iOS on-screen keyboard repeats only while a character stands
// before the caret. xterm's hidden textarea is empty most of the time, so iOS sent one
// keydown and stopped. With a character in it iOS repeats the keydown, and xterm sends
// one delete for each, as for a hardware keyboard. xterm prevents those keydowns, so the
// character stays. A space, because it ends no word for the keyboard and does no harm
// should xterm ever send the whole field.
export const placeholder = " ";

export function isIosDevice({ userAgent = "", maxTouchPoints = 0 }) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return true;
  // iPadOS Safari reports a Mac; only the touch screen tells them apart.
  return /Macintosh/.test(userAgent) && maxTouchPoints > 1;
}

/** Keeps the hidden textarea of an opened terminal from being empty. iOS only. */
export function attachDeleteRepeat(terminal) {
  const { textarea } = terminal;
  // xterm's `nowrap` collapses a lone space, and iOS then finds nothing before the caret.
  // `pre` keeps it and does not wrap either.
  textarea.style.whiteSpace = "pre";
  let composing = false;
  let timer;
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
    keydown: cancel,
    keyup: refill,
    input: refill,
    compositionstart: compositionStart,
    compositionend: compositionEnd,
  };
  for (const [type, listener] of Object.entries(listeners))
    textarea.addEventListener(type, listener);
  // Enter, Ctrl+C and every paste send data and clear the textarea.
  const data = terminal.onData(refill);
  return () => {
    cancel();
    data.dispose();
    textarea.style.whiteSpace = "";
    for (const [type, listener] of Object.entries(listeners))
      textarea.removeEventListener(type, listener);
  };
}
