// The contract of the overridable part `chat.composer`, version 1: the props a mod's
// replacement or wrapper receives, and no host internals. Keys may be added within a
// version; the version rises when a key is removed or its meaning changes.
//
//   session      { id, cli, status }: the session's id, its CLI id and its status
//   text         the draft
//   setText(v)   sets the draft and clears the "sent" hint; ignores a value that is not
//                a string and cuts a longer one to maxLength
//   maxLength    the most characters the draft holds (the default field's limit)
//   canType      the draft may be typed into (not headless, session running)
//   busy         a message is being delivered or the delivery is locked: read-only
//   canSend      exactly the negation of the default Send button's disabled
//   send()       sends the draft with its attachments; does nothing unless canSend
//   canStop      the CLI writes an answer that stop() would end
//   stopping     a stop was asked for and the answer has not ended yet
//   stop()       ends the running answer; the session goes on. Nothing unless canStop
//   status       "idle" | "pending" (a request is open) | "sent" (last message sent)
//   attachments  { items, add(files), canAdd, remove(id), canRemove, uploading, error }
//                items: [{ id, name, status, error }]; status is "ready" (saved),
//                "uploading" (waiting or in progress) or "failed" (remove it and add it
//                again); error is the reason text of a failed upload, else null
//                canAdd: true only when add() would be taken (not while loading or
//                uploading); canRemove: true only when remove() would be taken, exactly
//                when the default list's x is enabled; error: the shown text or null
import { MAX_CHAT_TEXT } from "./composer-registry.js";

/** Whether the draft may be typed into: the default field is enabled then. */
export function composerCanType(state) {
  const { session } = state;
  return !session.pipeline?.headless && session.status === "running";
}

/** Whether the draft is read-only: a message is being delivered or the delivery is locked. */
export function composerBusy(state) {
  return Boolean(state.busy || state.deliveryLocked);
}

/** Whether files may be added: the default attachments control is enabled then. */
export function composerCanAdd(state) {
  const { session } = state;
  return !(
    state.deliveryLocked ||
    session.pipeline?.headless ||
    session.status !== "running" ||
    session.purpose === "login" ||
    state.busy ||
    state.modelPending
  );
}

/** Whether an attachment may be removed: the default list's x is enabled then. */
export function composerCanRemove(state) {
  const { attachments } = state;
  return composerCanAdd(state) && !attachments.loading && !attachments.uploading;
}

/** Whether the default Send button is enabled; the button takes its `disabled` from it. */
export function composerCanSend(state) {
  const { session, text, attachments } = state;
  return !(
    state.deliveryLocked ||
    state.sendHeld ||
    session.pipeline?.headless ||
    state.busy ||
    state.modelPending ||
    attachments.uploading ||
    attachments.blocked ||
    (!text.trim() && !attachments.attachments.length) ||
    session.status !== "running"
  );
}

/** The attachments a user sees in the composer: saved ones and not yet saved uploads. */
function attachmentItems(attachments) {
  const saved = attachments.attachments || [];
  const items = saved.map((item) => ({
    id: item.key,
    name: item.name,
    status: "ready",
    error: null,
  }));
  for (const item of attachments.pending || []) {
    if (
      item.status !== "failed" &&
      saved.some((attachment) => attachment.path === item.receipt?.path)
    )
      continue;
    items.push({
      id: item.key,
      name: item.name,
      status: item.status === "failed" ? "failed" : "uploading",
      error: item.status === "failed" ? item.error || null : null,
    });
  }
  return items;
}

/**
 * `state`: the composer's props (`session`, `text`, `setText`, `setSent`, `sent`,
 * `busy`, `deliveryLocked`, `sendHeld`, `modelPending`, `requestPending`,
 * `attachments`, `answerStop`, `submit`). Rebuilt on every render.
 */
export function composerContract(state) {
  const { session, attachments, answerStop } = state;
  const canStop = Boolean(answerStop?.available && !answerStop.stopping);
  const canSend = composerCanSend(state);
  // The hook refuses while an upload runs or for an unsupported session, and the default
  // control stays disabled while it loads: add() is only taken when none of these hold.
  const canAdd =
    composerCanAdd(state) &&
    Boolean(attachments.supported) &&
    !attachments.loading &&
    !attachments.uploading;
  const canRemove = composerCanRemove(state);
  return {
    session: { id: session.id, cli: session.tool, status: session.status },
    text: state.text,
    maxLength: MAX_CHAT_TEXT,
    // A draft over the limit or of another type cannot be stored: the host never passes it on.
    setText(value) {
      if (typeof value !== "string") return;
      state.setText(value.length > MAX_CHAT_TEXT ? value.slice(0, MAX_CHAT_TEXT) : value);
      state.setSent(false);
    },
    canType: composerCanType(state),
    busy: composerBusy(state),
    canSend,
    // `submit` only needs preventDefault from its event, so no form is required.
    send() {
      if (canSend) state.submit({ preventDefault() {} });
    },
    canStop,
    stopping: Boolean(answerStop?.stopping),
    stop() {
      if (canStop) void answerStop.stop();
    },
    status: state.requestPending ? "pending" : state.sent ? "sent" : "idle",
    attachments: {
      items: attachmentItems(attachments),
      add(files) {
        if (canAdd) attachments.add(files);
      },
      canAdd,
      remove(id) {
        if (canRemove) attachments.remove(id);
      },
      canRemove,
      uploading: Boolean(attachments.uploading),
      error: attachments.error || null,
    },
  };
}
