// The contract of the overridable part `chat.composer`, version 1: the props a mod's
// replacement or wrapper receives, and nothing else. Keep it small and stable.
//
//   session      { id, cli, status }: the session's id, its CLI id and its status
//   text         the draft; setText(value) sets it and clears the "sent" hint
//   canType      the draft may be typed into (not headless, session running)
//   busy         a message is being delivered or the delivery is locked: read-only
//   canSend      exactly the negation of the default Send button's disabled
//   send()       sends the draft with its attachments; does nothing unless canSend
//   status       "idle" | "pending" (a request is open) | "sent" (last message sent)
//   attachments  { items, add(files), canAdd, remove(id), uploading, error }
//                items: [{ id, name, status }], status "ready" (saved), "uploading"
//                (waiting or in progress) or "failed" (remove it and add it again);
//                canAdd: true only when add() would be taken (not while loading or uploading); error: the shown text or null
export const composerPartVersion = 1;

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
    });
  }
  return items;
}

/**
 * `state`: the composer's props (`session`, `text`, `setText`, `setSent`, `sent`,
 * `busy`, `deliveryLocked`, `sendHeld`, `modelPending`, `requestPending`,
 * `attachments`, `submit`). Rebuilt on every render.
 */
export function composerContract(state) {
  const { session, attachments } = state;
  const canSend = composerCanSend(state);
  // The hook refuses while an upload runs or for an unsupported session, and the default
  // control stays disabled while it loads: add() is only taken when none of these hold.
  const canAdd =
    composerCanAdd(state) &&
    Boolean(attachments.supported) &&
    !attachments.loading &&
    !attachments.uploading;
  return {
    session: { id: session.id, cli: session.tool, status: session.status },
    text: state.text,
    setText(value) {
      state.setText(value);
      state.setSent(false);
    },
    // Mirrors the default textarea's disabled (it ignores purpose "login" too).
    canType: !session.pipeline?.headless && session.status === "running",
    busy: Boolean(state.busy || state.deliveryLocked),
    canSend,
    // `submit` only needs preventDefault from its event, so no form is required.
    send() {
      if (canSend) state.submit({ preventDefault() {} });
    },
    status: state.requestPending ? "pending" : state.sent ? "sent" : "idle",
    attachments: {
      items: attachmentItems(attachments),
      add(files) {
        if (canAdd) attachments.add(files);
      },
      canAdd,
      remove: (id) => attachments.remove(id),
      uploading: Boolean(attachments.uploading),
      error: attachments.error || null,
    },
  };
}
