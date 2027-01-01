import React from "react";
import Icon from "../../components/Icon.jsx";
import useTouchTap from "../../lib/useTouchTap.js";
import { assistantCopy as copy } from "../../lib/i18n/messages/assistants.js";
import "./composer-suggestion.css";

// A button right below the text field: iOS may swallow its click (useTouchTap.js).
function TapButton({ onTap, children, ...props }) {
  const tap = useTouchTap(onTap);
  return (
    <button
      type="button"
      {...props}
      {...tap}
      onClick={(event) => {
        tap.onClick(event);
        if (!event.defaultPrevented) onTap();
      }}
    >
      {children}
    </button>
  );
}

/**
 * The suggested next message in the composer's button row, where it takes no height of
 * its own: a tap puts it into the field (`onAccept`), nothing is sent. `hintId` is the
 * id of the keyboard hint that describes the field, without one on touch screens.
 */
export default function ComposerSuggestion({ text, hintId, onAccept, onDismiss }) {
  return (
    <div
      className="composer-suggestion"
      role="group"
      aria-label={copy.suggestion.label}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onDismiss();
      }}
    >
      {hintId && (
        <span className="sr-only" id={hintId}>
          {copy.suggestion.hint(text)}
        </span>
      )}
      <TapButton
        className="composer-suggestion-accept"
        aria-label={copy.suggestion.accept(text)}
        title={text}
        onTap={onAccept}
      >
        <span className="composer-suggestion-text">{text}</span>
        {hintId && <kbd aria-hidden="true">{copy.suggestion.key}</kbd>}
      </TapButton>
      <TapButton
        className="composer-suggestion-dismiss"
        aria-label={copy.suggestion.dismiss}
        onTap={onDismiss}
      >
        <Icon name="close" size={13} />
      </TapButton>
    </div>
  );
}
