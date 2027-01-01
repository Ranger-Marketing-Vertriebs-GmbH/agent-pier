import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { deliveryScope } from "./chat-draft.js";
import { localChatDraft } from "./chat-draft-seed.js";
import { awaitsConfirmation, rereadable, sendHeld } from "./delivery-confirmation.js";
import { registerComposer } from "./composer-registry.js";
import { liveClient } from "../../lib/live/live-client.js";
import { startLiveTopic } from "../../lib/live/live-topic-reader.js";
import { chatDeliveryCopy as copy } from "../../lib/i18n/messages/chat.js";
import { browserUuid } from "../../lib/browser-uuid.js";

// Deliveries whose server status may still change: unresolved ones, and handoffs the
// CLI has yet to confirm (accepted or hook-blocked), for a while (rereadable).
const changeable = (item) =>
  item.recoveryAttempt ||
  (awaitsConfirmation(item)
    ? rereadable(item, Date.now())
    : !["handed-off", "accepted"].includes(item.status));
const receiptStatuses = [
  "absent",
  "pending",
  "handed-off",
  "accepted",
  "rejected",
  "uncertain",
];

export default function useChatDelivery({ session, request, active }) {
  const scope = deliveryScope(session);
  const draft = useMemo(() => localChatDraft(scope), [scope]);
  const state = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  const [sending, setSending] = useState(false);
  const [recovering, setRecovering] = useState(null);
  const [sendError, setSendError] = useState("");
  const operation = useRef(null);
  const checkVersion = useRef(0);
  const id = [state.outbox, ...state.recent.filter(changeable)]
    .filter(Boolean)
    .map((item) => item.id)
    .join(",");
  useEffect(() => {
    const changed = (event) => {
      if (event.key?.startsWith(draft.key)) draft.reload();
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [draft]);
  useEffect(() => () => operation.current?.abort(), [draft]);
  // The session's Changes tab appends review notes to this draft while it is mounted.
  useEffect(() => registerComposer(scope, draft), [scope, draft]);
  const check = useCallback(
    async (signal) => {
      if (operation.current) return;
      const state = draft.getSnapshot();
      const items = [state.outbox, ...state.recent.filter(changeable)].filter(Boolean);
      const version = ++checkVersion.current;
      for (const pending of items) {
        try {
          const result = await request(
            `/sessions/${session.id}/input/${pending.id}?scope=${encodeURIComponent(scope)}`,
            "GET",
            undefined,
            signal,
          );
          if (
            version === checkVersion.current &&
            !signal?.aborted &&
            result.deliveryId === pending.id &&
            receiptStatuses.includes(result.status)
          )
            // Dismissed in another browser tab or window: the notice goes here too.
            await (result.dismissed ? draft.dismiss(pending.id) : draft.receipt(result));
        } catch {
          // A failed status read says nothing about native delivery. Retain custody.
        }
      }
    },
    [draft, request, session.id, scope],
  );
  // Pending deliveries are read once, then again on each `changed` of the live
  // `session.deliveries` signal; only without the channel every 2.5 s while visible.
  useEffect(() => {
    if (!active || !id) return;
    const reader = startLiveTopic({
      topicId: `session.deliveries:${session.id}`,
      // The signal names no route of its own: its "read" is this chat's own reads.
      path: "deliveries",
      client: liveClient(),
      read: (_path, signal) => check(signal),
      report: () => {},
    });
    return () => reader.stop();
  }, [active, id, check, session.id]);

  // `own`: a text to send instead of the draft, which then stays as it is. `ownId`: the
  // delivery's id where every browser must use the same one (codex-question-row.js).
  const send = async (messages = [], context = {}, own = null, ownId = null) => {
    if (operation.current) return;
    const old = draft.getSnapshot().outbox;
    if (old && old.status !== "absent") return;
    // A hook-blocked text may still be in the CLI prompt: sending could double it.
    if (sendHeld(draft.getSnapshot())) return;
    const controller = new AbortController();
    operation.current = controller;
    checkVersion.current++;
    setSending(true);
    setSendError("");
    let item, timeout, ended;
    try {
      item = old
        ? await draft.retryAbsent(messages, context)
        : await draft.enqueue(ownId ?? browserUuid(), messages, context, own);
      if (!item || !["waiting", "absent"].includes(item.status)) return;
      timeout = setTimeout(() => controller.abort(), 15000);
      const result = await request(
        `/sessions/${session.id}/input`,
        "POST",
        {
          text: item.text,
          submit: true,
          deliveryId: item.id,
          deliveryScope: item.scope,
          ...(item.stopNoteIds?.length ? { stopNoteIds: item.stopNoteIds } : {}),
        },
        controller.signal,
      );
      checkVersion.current++;
      // The owner gave up on an earlier delivery under this fixed id.
      ended = Boolean(ownId && result.dismissed && result.deliveryId === item.id);
      if (ended) await draft.dismiss(item.id);
      else if (draft.getSnapshot().outbox?.id === item.id) {
        if (
          result.deliveryId === item.id &&
          ["handed-off", "accepted", "pending", "uncertain", "rejected"].includes(
            result.status,
          )
        )
          await draft.receipt(result);
        else
          await draft.receipt({
            deliveryId: item.id,
            status: "checking",
            error: copy.disconnected,
          });
      }
    } catch (error) {
      if (!item) setSendError(copy.prepareFailed);
      if (item && draft.getSnapshot().outbox?.id === item.id)
        await draft.receipt({
          deliveryId: item.id,
          status: "checking",
          error: controller.signal.aborted ? copy.timeout : error.message,
        });
    } finally {
      clearTimeout(timeout);
      operation.current = null;
      setSending(false);
      await check();
    }
    if (ended) await send(messages, context, own);
  };

  const recover = async (id, mode = "retry") => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    checkVersion.current++;
    setRecovering(id);
    setSendError("");
    let item, timeout;
    try {
      item = await draft.beginRecovery(id, browserUuid(), mode);
      if (!item) return;
      timeout = setTimeout(() => controller.abort(), 15000);
      const result = await request(
        `/sessions/${session.id}/input/${id}/recovery`,
        "POST",
        { ...item.recoveryAttempt, deliveryScope: item.scope, text: item.text },
        controller.signal,
      );
      if (
        result.deliveryId === id &&
        result.recovery?.requestId === item.recoveryAttempt.attemptId &&
        ["handed-off", "accepted", "pending", "uncertain", "rejected"].includes(
          result.status,
        )
      )
        await draft.receipt(result);
      else setSendError(copy.disconnected);
    } catch (error) {
      setSendError(
        item
          ? controller.signal.aborted
            ? copy.timeout
            : error.message
          : copy.prepareFailed,
      );
    } finally {
      clearTimeout(timeout);
      operation.current = null;
      setRecovering(null);
      await check();
    }
  };

  // A held message can be withdrawn while its text has not reached the TUI.
  const cancel = async (id) => {
    const item = draft.getSnapshot().recent.find((entry) => entry.id === id);
    if (!item) return;
    setSendError("");
    try {
      const result = await request(`/sessions/${session.id}/input/${id}/cancel`, "POST", {
        deliveryScope: item.scope,
      });
      if (result?.deliveryId === id) await draft.receipt(result);
    } catch (error) {
      setSendError(error.message);
    } finally {
      await check();
    }
  };

  // The owner gives up on an uncertain delivery: the server ends it for good, and
  // writes nothing to the TUI, before its notice leaves the chat in every tab.
  const dismiss = async (id) => {
    const current = draft.getSnapshot();
    const item = [current.outbox, ...current.recent].find((entry) => entry?.id === id);
    if (!item || operation.current) return;
    setSendError("");
    try {
      const result = await request(
        `/sessions/${session.id}/input/${id}/dismiss`,
        "POST",
        {
          deliveryScope: item.scope,
        },
      );
      if (result?.deliveryId !== id) setSendError(copy.disconnected);
      // Delivered meanwhile: its receipt says so and nothing was dismissed.
      else await (result.dismissed ? draft.dismiss(id) : draft.receipt(result));
    } catch (error) {
      // The server no longer knows the delivery: nothing is left to end.
      if (error.status === 404) await draft.dismiss(id);
      else setSendError(error.message);
    } finally {
      await check();
    }
  };

  // A hook-blocked message whose text left the CLI prompt goes out again as a new
  // message, only from an empty composer so nothing typed meanwhile is sent with it.
  const resend = async (id, messages = []) => {
    const current = draft.getSnapshot();
    if (
      operation.current ||
      current.outbox ||
      current.text.trim() ||
      current.attachments.length
    )
      return;
    await draft.reuse(id);
    await send(messages);
  };

  return {
    ...state,
    cancel,
    dismiss,
    resend,
    storageError: state.storageError || sendError,
    draft,
    sending,
    recovering,
    recover,
    send,
    check: () => check(),
    setText: (text) => draft.change({ text }),
    setAttachments: (update) => {
      const previous = draft.getSnapshot().attachments;
      draft.change({
        attachments: typeof update === "function" ? update(previous) : update,
      });
    },
    locked: Boolean(state.outbox) || Boolean(recovering),
    sendHeld: sendHeld(state),
  };
}
