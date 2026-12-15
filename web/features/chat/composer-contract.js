// The contract of the overridable part `chat.composer`, version 1: the props a mod's
// replacement or wrapper receives, and nothing else. Keep it small and stable.
export const composerPartVersion = 1;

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
  const items = saved.map((item) => ({ id: item.key, name: item.name }));
  for (const item of attachments.pending || []) {
    if (
      item.status !== "failed" &&
      saved.some((attachment) => attachment.path === item.receipt?.path)
    )
      continue;
    items.push({ id: item.key, name: item.name });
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
  return {
    session: { id: session.id, cli: session.tool, status: session.status },
    text: state.text,
    setText(value) {
      state.setText(value);
      state.setSent(false);
    },
    canType: !session.pipeline?.headless && session.status === "running",
    busy: Boolean(state.busy),
    canSend,
    // `submit` only needs preventDefault from its event, so no form is required.
    send() {
      if (canSend) return state.submit({ preventDefault() {} });
    },
    status: state.requestPending ? "pending" : state.sent ? "sent" : "idle",
    attachments: {
      items: attachmentItems(attachments),
      add: (files) => attachments.add(files),
      remove: (id) => attachments.remove(id),
      uploading: Boolean(attachments.uploading),
    },
  };
}
