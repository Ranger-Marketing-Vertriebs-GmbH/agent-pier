import React from "react";
import { createPortal } from "react-dom";
import HostConfirmDialog from "../../components/ConfirmDialog.jsx";
import HostModal from "../../components/Modal.jsx";

// The dialogs a mod gets as `api.ui.Modal` and `api.ui.ConfirmDialog`. A mod opens them
// from area components, which sit inside AgentPier's own markup (the composer toolbar
// is inside the chat input's <form>). Rendered through a portal to document.body, the
// dialog is never nested in that form; and because React events bubble through
// portals along the component tree, the wrapper stops them here, so keys, submits and
// clicks inside a mod's dialog never reach the handlers around the area. The shared
// Modal stays as it is: its many callers are written for in-place rendering (their
// events and focus reach the surrounding component), which this must not change.
const stop = (event) => event.stopPropagation();
const STOPPED = [
  "onKeyDown",
  "onKeyUp",
  "onKeyPress",
  "onSubmit",
  "onChange",
  "onInput",
  "onClick",
  "onMouseDown",
  "onPointerDown",
  "onFocus",
  "onBlur",
];
const stoppers = Object.fromEntries(STOPPED.map((name) => [name, stop]));

function portal(children) {
  if (typeof document === "undefined") return children;
  return createPortal(
    <div className="mod-dialog-portal" {...stoppers}>
      {children}
    </div>,
    document.body,
  );
}

export function Modal(props) {
  return portal(<HostModal {...props} />);
}

export function ConfirmDialog(props) {
  return portal(<HostConfirmDialog {...props} />);
}
