import { useEffect, useRef } from "react";
import Icon from "../../components/Icon.jsx";
import useTouchTap from "../../lib/useTouchTap.js";
import { chatComposerCopy as copy } from "../../lib/i18n/messages/chat.js";
import "./answer-stop.css";

/**
 * Stop beside Send while the CLI writes an answer (useAnswerStop.js), and what screen
 * readers hear of it. `moveFocus` takes the focus on to the message field: the button leaves with the turn.
 */
export default function AnswerStopButton({ answerStop, moveFocus }) {
  const { available, stopping, stopped, stop } = answerStop;
  const pressed = useRef(false);
  const press = () => {
    pressed.current = true;
    moveFocus();
    void stop();
  };
  // The second press of a double click lands on the disabled button and drops the focus.
  useEffect(() => {
    if (available || !pressed.current) return;
    pressed.current = false;
    if (!document.activeElement || document.activeElement === document.body) moveFocus();
  });
  const tap = useTouchTap(press);
  return (
    <>
      <span className="visually-hidden chat-stop-status" role="status">
        {stopping ? copy.answerStopping : stopped ? copy.answerStopped : ""}
      </span>
      {available && (
        <button
          {...tap}
          type="button"
          className="button secondary chat-stop"
          aria-label={stopping ? copy.answerStopping : copy.answerStop}
          disabled={stopping}
          onClick={(event) => {
            tap.onClick(event);
            if (!event.defaultPrevented) press();
          }}
        >
          <Icon name="stop" size={12} fill />
          <span className="chat-stop-label">
            {stopping ? copy.answerStopping : copy.answerStopShort}
          </span>
        </button>
      )}
    </>
  );
}
