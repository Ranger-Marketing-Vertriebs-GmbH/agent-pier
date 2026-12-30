import React, { useId } from "react";
import Button from "../../components/Button.jsx";
import { requestCopy as copy } from "../../lib/i18n/messages/requests.js";
import { notesLimit } from "../../../server/features/requests/question-limits.js";

/**
 * The note the owner rejects a request with: a text field and the one button that rejects
 * while it is open, named `reject` without a text. The caller keeps `text`, so it survives
 * a failed answer. `plan`: the request is a Claude plan, whose rejection keeps Claude
 * planning.
 */
export default function RejectNote(props) {
  const { plan, busy, text, reject, onChange, send, onInteract } = props;
  const field = useId();
  const words = plan ? copy.planNote : copy.rejectNote;
  return (
    <form
      className="native-request-note"
      onSubmit={(event) => {
        event.preventDefault();
        send(text.trim() ? text : undefined);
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
      <Button type="submit" variant="primary" disabled={busy}>
        {text.trim() ? words.send : reject}
      </Button>
    </form>
  );
}
