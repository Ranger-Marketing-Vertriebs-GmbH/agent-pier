import React, { useId } from "react";
import Button from "../../components/Button.jsx";
import { requestCopy as copy } from "../../lib/i18n/messages/requests.js";
import { notesLimit } from "../../../server/features/requests/question-limits.js";

/**
 * The note the owner rejects a request with: a text field and its own send button. The
 * caller keeps `text`, so it survives a failed answer. `plan`: the request is a Claude
 * plan, whose rejection keeps Claude planning.
 */
export default function RejectNote({ plan, busy, text, onChange, send, onInteract }) {
  const field = useId();
  const words = plan ? copy.planNote : copy.rejectNote;
  return (
    <form
      className="native-request-note"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim()) send(text);
      }}
      onFocus={onInteract}
      onKeyDown={onInteract}
    >
      <label htmlFor={field}>{words.label}</label>
      <textarea
        id={field}
        dir="auto"
        autoComplete="off"
        autoFocus
        maxLength={notesLimit}
        disabled={busy}
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
      <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
        {words.send}
      </Button>
    </form>
  );
}
