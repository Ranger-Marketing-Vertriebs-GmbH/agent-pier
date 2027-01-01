import { commonCopy } from "../../lib/i18n/messages/common.js";
import { chatComposerCopy as copy } from "../../lib/i18n/messages/chat.js";
import { providerNames } from "./presentation.js";
import React, { useEffect, useLayoutEffect, useRef } from "react";
import SlashCompletion from "./SlashCompletion.jsx";
import useSlashCompletion from "./useSlashCompletion.js";
import AnswerStopButton from "./AnswerStopButton.jsx";
import ChatAttachments from "./ChatAttachments.jsx";
import ModArea from "../../lib/mods/ModArea.js";
import Part from "../../lib/mods/Part.js";
import PartUpdateNotice from "../mods/PartUpdateNotice.jsx";
import {
  composerBusy,
  composerCanAdd,
  composerCanRemove,
  composerCanSend,
  composerCanType,
  composerContract,
} from "./composer-contract.js";
import { MAX_CHAT_TEXT } from "./composer-registry.js";
import DictationButton from "../dictation/DictationButton.jsx";
import { enterKeyHint, sendHint, shouldSubmitOnEnter } from "./enter-submit.js";
import useTouchTap, { submitForm as submitByTap } from "../../lib/useTouchTap.js";
import useNarrow from "../../lib/useNarrow.js";
import { breakpoints, mediaQueries } from "../../lib/breakpoints.js";
function DefaultComposer({
  submit,
  session,
  request,
  text,
  setText,
  setSent,
  touchInput,
  sent,
  busy,
  modelPending,
  requestPending = false,
  deliveryLocked = false,
  attachments,
  canSend,
  canAdd,
  canRemove,
  answerStop,
}) {
  const input = useRef(null);
  const sendButton = useRef(null);
  const restoreFocus = useRef(false);
  // The button sits right below the text: iOS swallows clicks next to the cursor.
  const sendTap = useTouchTap(submitByTap);
  const locked = composerBusy({ busy, deliveryLocked });
  // Phone layout: the window's width, or the pane's inside a split view.
  const phone = useNarrow(mediaQueries.phone, breakpoints.phone);
  const phoneRef = useRef(phone);
  phoneRef.current = phone;
  const completion = useSlashCompletion({
    session,
    request,
    text,
    setText,
    setSent,
    input,
    disabled:
      busy ||
      deliveryLocked ||
      modelPending ||
      session.pipeline?.headless ||
      session.status !== "running" ||
      session.purpose === "login",
  });
  useLayoutEffect(() => {
    const element = input.current;
    element.style.height = "";
    if (phone) {
      element.style.height = "auto";
      element.style.height = `${Math.min(element.scrollHeight, 144)}px`;
    }
  }, [text, phone]);
  // Delivery only makes the field read-only, so Enter keeps focus. If the focus
  // still rests on the composer area when the lock lifts, hand it back.
  useEffect(() => {
    if (locked || !restoreFocus.current) return;
    restoreFocus.current = false;
    const active = document.activeElement;
    const idle = !active || active === document.body || active === sendButton.current;
    const compact = touchInput || phoneRef.current;
    if (idle && !compact && input.current && !input.current.disabled)
      input.current.focus({ preventScroll: true });
  }, [locked, touchInput]);
  const submitForm = (event) => {
    const active = document.activeElement;
    restoreFocus.current =
      !active ||
      active === document.body ||
      active === input.current ||
      active === sendButton.current;
    return submit(event);
  };
  return (
    <form className="composer chat-composer" onSubmit={submitForm}>
      <SlashCompletion completion={completion} />
      <ChatAttachments {...attachments} disabled={!canAdd} canRemove={canRemove} />
      <textarea
        ref={input}
        aria-autocomplete="list"
        aria-controls={completion.open ? completion.id : undefined}
        aria-activedescendant={
          completion.open ? `${completion.id}-${completion.selected}` : undefined
        }
        onFocus={completion.onFocus}
        onBlur={completion.onBlur}
        aria-label={commonCopy.message}
        placeholder={commonCopy.messagePlaceholder(providerNames[session.tool])}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setSent(false);
        }}
        readOnly={locked}
        aria-busy={locked || undefined}
        disabled={!composerCanType({ session })}
        maxLength={MAX_CHAT_TEXT}
        rows={1}
        enterKeyHint={enterKeyHint(touchInput)}
        onPaste={(event) => {
          if (!event.clipboardData.files.length) return;
          event.preventDefault();
          if (!locked && !modelPending) attachments.add(event.clipboardData.files);
        }}
        onKeyDown={(event) => {
          if (completion.onKeyDown(event)) return;
          if (!shouldSubmitOnEnter(event, touchInput)) return;
          event.preventDefault();
          if (!event.repeat) submitForm(event);
        }}
      />
      <div className="chat-compose-actions">
        <span className={`chat-send-hint${requestPending || sent ? " has-status" : ""}`}>
          {requestPending
            ? copy.requestPending
            : sent
              ? copy.messageSent
              : sendHint(touchInput)}
        </span>
        <ModArea name="composer.toolbar" session={session} />
        <DictationButton
          text={text}
          onText={(value) => {
            setText(value);
            setSent(false);
          }}
          disabled={
            locked ||
            modelPending ||
            session.pipeline?.headless ||
            session.status !== "running" ||
            session.purpose === "login"
          }
        />
        <AnswerStopButton
          answerStop={answerStop}
          moveFocus={() => {
            // On to the next message; a phone would open its keyboard.
            if (!touchInput) input.current?.focus({ preventScroll: true });
          }}
        />
        <button
          ref={sendButton}
          {...sendTap}
          className="button primary chat-send"
          aria-label={busy ? commonCopy.sending : commonCopy.send}
          disabled={!canSend}
        >
          <span className="chat-send-label">
            {busy ? commonCopy.sending : commonCopy.send}
          </span>{" "}
          <span aria-hidden="true">↑</span>
        </button>
      </div>
    </form>
  );
}

// `sendHeld`: a hook-blocked text may still be in the CLI prompt; typing stays, sending waits.
export default function ChatComposer(props) {
  const state = { ...props, deliveryLocked: props.deliveryLocked ?? false };
  const canSend = composerCanSend(state);
  const canAdd = composerCanAdd(state);
  const canRemove = composerCanRemove(state);
  return (
    <Part
      id="chat.composer"
      session={props.session}
      contract={composerContract(state)}
      notice={PartUpdateNotice}
    >
      <DefaultComposer
        {...props}
        canSend={canSend}
        canAdd={canAdd}
        canRemove={canRemove}
      />
    </Part>
  );
}
