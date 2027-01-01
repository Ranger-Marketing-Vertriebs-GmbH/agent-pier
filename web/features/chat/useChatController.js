import useTouchInput from "./useTouchInput.js";
import { nativeDeliveryStates } from "./native-delivery-state.js";
import { assertChatSnapshot } from "./chat-sync.js";
import useChatStream from "./useChatStream.js";
import useAnswerStop from "./useAnswerStop.js";
import useChatDelivery from "./useChatDelivery.js";
import useChatAttachments from "./useChatAttachments.js";
import { withReadyUploads } from "./chat-upload-send.js";
import { deliveryScope } from "./chat-draft.js";
import { questionCards } from "./codex-questions.js";
import { writeReplies } from "../../../server/features/clis/codex/question-reply.js";
import { restoreScrollAnchor, scrollAnchor } from "./chat-scroll-anchor.js";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { chatAttachmentCopy as attachmentCopy } from "../../lib/i18n/messages/chat.js";
export default function useChatController({ active, session, request, onConnection }) {
  const [error, setError] = useState(""),
    [sent, setSent] = useState(false),
    [picking, setPicking] = useState(false);
  const touchInput = useTouchInput();
  const [modelPending, setModelPending] = useState(false);
  const delivery = useChatDelivery({ session, request, active });
  const { text, setText } = delivery;
  const busy = delivery.sending;
  const attachmentState = useChatAttachments({
    session,
    request,
    draft: delivery.draft,
    // A pending model change blocks sending only; attaching touches no terminal.
    disabled: busy || delivery.locked,
    attachments: delivery.attachments,
    setAttachments: delivery.setAttachments,
  });
  const { attachments, uploading } = attachmentState;
  const [tasksOpen, setTasksOpen] = useState(false);
  const taskTrigger = useRef(null),
    taskOpener = useRef(null);
  const closeTasks = () => setTasksOpen(false);
  const openTasks = (event) => {
    taskOpener.current = event?.currentTarget || taskTrigger.current;
    setTasksOpen(true);
  };
  // Focus returns once the modal sheet has left: while it is open the page is inert,
  // and Safari never focused the clicked opener in the first place.
  const tasksWereOpen = useRef(false);
  useEffect(() => {
    if (tasksWereOpen.current && !tasksOpen) {
      const opener = taskOpener.current?.isConnected
        ? taskOpener.current
        : taskTrigger.current;
      opener?.focus();
    }
    tasksWereOpen.current = tasksOpen;
  }, [tasksOpen]);
  // Synchronous guard: a double Enter must not start a second send before state updates.
  const submitting = useRef(false);
  const output = useRef(null),
    outputHeight = useRef(0),
    stick = useRef(true),
    scroll = useRef(0);
  const stream = useChatStream({ active, session, request, onConnection, output, stick });
  const { data, loadError, restored, restoreScroll, followBottom, saveScroll } = stream;
  const answerStop = useAnswerStop({ session, data, request });
  // Cached rows are not server evidence: deliveries are judged on live frames only.
  useEffect(() => {
    if (delivery.reset && !data?.restored)
      void delivery.draft.observeReset(data, session.restartGeneration || 0);
  }, [data, delivery.draft, delivery.reset, session.restartGeneration]);
  useEffect(() => {
    if (data?.messages && !data.restored && delivery.recent.length)
      void delivery.draft.observeMessages(data.messages);
  }, [data, delivery.draft, delivery.recent]);
  useLayoutEffect(() => {
    const element = output.current;
    if (!active || !element) return;
    outputHeight.current = element.clientHeight;
    const saved = restoreScroll.current;
    restoreScroll.current = null;
    if (saved) stick.current = !restoreScrollAnchor(element, saved);
    if (saved && !stick.current) scroll.current = element.scrollTop;
    else element.scrollTop = stick.current ? element.scrollHeight : scroll.current;
    scroll.current = element.scrollTop;
    // Keyboard animation and composer growth resize the message viewport without
    // changing the transcript, and live rows (a live-status frame's preparing line,
    // a wrapping reply) grow its content without a new snapshot. Follow its bottom
    // only while already following.
    const observer = new ResizeObserver(() => {
      if (stick.current) {
        element.scrollTop = element.scrollHeight;
        scroll.current = element.scrollTop;
      }
      outputHeight.current = element.clientHeight;
    });
    observer.observe(element);
    for (const row of element.children) observer.observe(row);
    const rows = new MutationObserver((changes) => {
      for (const change of changes) {
        for (const row of change.removedNodes)
          if (row.nodeType === Node.ELEMENT_NODE) observer.unobserve(row);
        for (const row of change.addedNodes)
          if (row.nodeType === Node.ELEMENT_NODE) observer.observe(row);
      }
    });
    rows.observe(element, { childList: true });
    // Only a laid-out view has a position worth keeping; the cache is update-only.
    const keep = (urgent) => {
      if (element.clientHeight > 0)
        saveScroll(scrollAnchor(element, stick.current), urgent);
    };
    const hide = () => {
      if (document.visibilityState === "hidden") keep(true);
    };
    document.addEventListener("visibilitychange", hide);
    return () => {
      observer.disconnect();
      rows.disconnect();
      document.removeEventListener("visibilitychange", hide);
      keep(false);
    };
  }, [active, restoreScroll, saveScroll]);
  useLayoutEffect(() => {
    // Follow the committed transcript before a queued scroll event can mistake
    // its new height for a user scrolling away from the bottom.
    if (!active || !output.current) return;
    // A cached chat adopted after the mount brings its own saved position.
    const late = data?.restored ? restoreScroll.current : null;
    if (late) {
      restoreScroll.current = null;
      stick.current = !restoreScrollAnchor(output.current, late);
      if (!stick.current) {
        scroll.current = output.current.scrollTop;
        return;
      }
    }
    if (followBottom.current) {
      followBottom.current = false;
      stick.current = true;
    }
    // A follow records where it went, so a step up in the same frame is seen as one.
    if (stick.current) {
      output.current.scrollTop = output.current.scrollHeight;
      scroll.current = output.current.scrollTop;
    }
  }, [
    data,
    stream.replies,
    active,
    delivery.outbox,
    delivery.recent,
    followBottom,
    restoreScroll,
  ]);
  const send = (messages, own = null, ownId = null) =>
    delivery.send(
      messages,
      {
        tool: session.tool,
        providerSessionId:
          data?.availability === "ready" && !data.restored && !data.observability?.stale
            ? data.providerSessionId
            : null,
        restartGeneration: session.restartGeneration || 0,
        stopNotes: data?.observability?.stopNotes,
      },
      own,
      ownId,
    );
  // The composer's send and a text of its own (sendText) share these guards and the
  // delivery; only the composer's message comes from, and leaves, the draft.
  async function deliver(message, own = null, ownId = null) {
    if (
      submitting.current ||
      session.pipeline?.headless ||
      !message.trim() ||
      busy ||
      modelPending ||
      uploading ||
      attachmentState.blocked ||
      delivery.locked ||
      session.status !== "running"
    )
      return;
    if (message.length > 32000) {
      setError(attachmentCopy.tooLong);
      return;
    }
    submitting.current = true;
    setError("");
    setSent(false);
    stick.current = true;
    try {
      await withReadyUploads(deliveryScope(session), () =>
        send(data?.messages || [], own, ownId),
      );
    } catch (err) {
      setError(err.message);
    } finally {
      submitting.current = false;
    }
  }
  function submit(event) {
    event.preventDefault();
    return deliver([text, ...attachments.map((file) => file.path)].join("\n"));
  }
  const sendText = (value) => deliver(value, value);
  // The cards of Codex's open questions. Rows of the device cache may be answered by now.
  const questions =
    restored || session.status !== "running" || session.pipeline?.headless
      ? []
      : questionCards(data?.messages || [], delivery);
  function answerQuestion({ deliveryId, questions: asked }, answers) {
    const text = writeReplies(
      asked.map(({ id, title }, index) => ({
        id,
        question: title,
        answer: answers[index],
      })),
    );
    // A rejected answer keeps its id on the server; the next one is a new delivery.
    const used = delivery.recent.some(({ id }) => id === deliveryId);
    return deliver(text, text, used ? null : deliveryId);
  }

  const choose = async (result) => {
    assertChatSnapshot(result);
    await delivery.draft.dismissReset();
    stream.choose(result);
    setPicking(false);
  };
  return {
    data,
    replies: stream.replies,
    liveStatus: stream.liveStatus,
    historyError: stream.historyError,
    historyLoading: stream.historyLoading,
    loadOlder: stream.loadOlder,
    restored,
    delivery: {
      ...delivery,
      send,
      nativeStates: restored
        ? new Map()
        : nativeDeliveryStates(
            [...delivery.recent, ...(delivery.outbox ? [delivery.outbox] : [])],
            data?.messages || [],
            data?.nativeInput?.providerSessionId === data?.providerSessionId
              ? data?.nativeInput
              : null,
            session.status === "running",
          ),
    },
    tasksOpen,
    closeTasks,
    taskTrigger,
    openTasks,
    setPicking,
    output,
    outputHeight,
    scroll,
    stick,
    picking,
    choose,
    loadError,
    error: delivery.storageError || error || answerStop.error,
    answerStop,
    setModelPending,
    submit,
    sendText,
    questions: {
      cards: questions,
      answer: answerQuestion,
      disabled:
        busy ||
        modelPending ||
        uploading ||
        attachmentState.blocked ||
        delivery.locked ||
        delivery.sendHeld,
    },
    text,
    setText,
    setSent,
    touchInput,
    sent,
    busy,
    modelPending,
    attachments: attachmentState,
  };
}
