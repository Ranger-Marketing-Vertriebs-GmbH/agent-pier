import { useEffect, useRef } from "react";
import { returnFocus } from "./return-focus.js";

// Text entry fields only: a select, checkbox or radio would open with a focus ring.
const fields = [
  "input:not([type=checkbox], [type=radio], [type=hidden], [type=button], [type=submit], [type=file])",
  "textarea",
]
  .map((selector) => `${selector}:not(:disabled)`)
  .join(", ");

/** Touch screens, where a focused field would open the on-screen keyboard. */
export const touchQuery = "(pointer: coarse), (hover: none)";

function visible(element) {
  return element.getClientRects().length > 0;
}

// Where focus returns when the dialog closes: the element that opened it, or for a tab
// whose switch the dialog refused, the tab that is still selected in its tab list.
function returnTarget(opener) {
  if (!(opener instanceof HTMLElement) || !opener.isConnected) return null;
  if (
    opener.getAttribute("role") === "tab" &&
    opener.getAttribute("aria-selected") !== "true"
  )
    return (
      opener
        .closest('[role="tablist"]')
        ?.querySelector('[role="tab"][aria-selected="true"]') || opener
    );
  return opener;
}

/**
 * Opens a `<dialog>` modally on mount and closes it on unmount. Initial focus never
 * lands on the close button: with a fine pointer it goes to a `[data-autofocus]`
 * element, else the first visible text entry field; on touch screens, or without
 * either, it stays on the dialog itself (which has no visible focus ring). Closing
 * returns focus to the element that opened the dialog: `opener` when given (Safari
 * on macOS does not focus a clicked button), else the element focused at open.
 */
export default function useModalDialog(opener = null) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    const back = opener || document.activeElement;
    // An `autofocus` dialog focuses itself in showModal(), so no control flashes a ring.
    dialog.setAttribute("autofocus", "");
    dialog.showModal();
    // On touch screens a focused field opens the on-screen keyboard, so the dialog
    // itself takes focus there and fields wait for a tap.
    const touch = window.matchMedia?.(touchQuery).matches;
    const target = touch
      ? null
      : [...dialog.querySelectorAll("[data-autofocus]")].find(
          (element) => !element.disabled && visible(element),
        ) || [...dialog.querySelectorAll(fields)].find(visible);
    (target || dialog).focus({ preventScroll: !target });
    return () => {
      dialog.close();
      // React removes the dialog before this cleanup, so focus has fallen back to the
      // body; an element the closing action focused itself keeps it.
      const active = document.activeElement;
      if (active && active !== document.body && !dialog.contains(active)) return;
      returnFocus(returnTarget(back), { preventScroll: true });
    };
    // Opened once; the opener is read when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return ref;
}
