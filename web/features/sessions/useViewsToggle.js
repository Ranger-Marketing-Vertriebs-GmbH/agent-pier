import { useEffect, useRef, useState } from "react";

/**
 * While the owner types in a phone's chat with the on-screen keyboard open, the view
 * tabs fold away and the header shows a toggle with the current view instead
 * (mobile-chat.css). `toggle` unfolds the tabs over the conversation; they fold again
 * on a press beside them, on a tab's click, and as soon as the keyboard closes or the
 * composer loses the focus, so the next time the keyboard opens they start folded.
 * `workspace` is the ref of the session workspace the composer lives in.
 */
export default function useViewsToggle() {
  const [open, setOpen] = useState(false);
  const workspace = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    let frame = 0;
    const typing = () =>
      document.documentElement.hasAttribute("data-keyboard-open") &&
      Boolean(workspace.current?.querySelector(".chat-compose-area:focus-within"));
    const fold = () => {
      if (!typing()) setOpen(false);
    };
    // A viewport change is read at once (keyboard-inset.js listens first and has
    // updated the root by now), so a keyboard that closes and reopens within a frame
    // still folds the tabs; and again after the frame, once the focus has settled.
    const check = () => {
      fold();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fold);
    };
    // During focusout the old element is still active: read after the frame only.
    const blurred = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fold);
    };
    const pressed = (event) => {
      if (!event.target.closest?.(".session-views-slot, .session-views-toggle"))
        setOpen(false);
    };
    const chosen = (event) => {
      if (event.target.closest?.(".session-views-slot button")) setOpen(false);
    };
    document.addEventListener("pointerdown", pressed);
    document.addEventListener("click", chosen);
    document.addEventListener("focusout", blurred);
    window.visualViewport?.addEventListener("resize", check);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", pressed);
      document.removeEventListener("click", chosen);
      document.removeEventListener("focusout", blurred);
      window.visualViewport?.removeEventListener("resize", check);
    };
  }, [open]);
  return { open, toggle: () => setOpen((value) => !value), workspace };
}
