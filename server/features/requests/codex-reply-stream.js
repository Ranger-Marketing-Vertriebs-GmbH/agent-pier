import { readQuestions } from "../clis/codex/question-reply.js";

// Codex app-server notifications as streamed reply text: each agent message item is
// one run; its deltas append, its completion or the end of its turn ends it.
// `target` is a NativeRequestChannel (streamDelta/streamCut/streamEnd).
//
// Codex drops a message it has not finished: a prompt sent while it writes aborts the
// model request inside the same turn, and an interrupt ends the turn. Neither completes
// the message's item, and no history has its text. So its end is reported as a cut, with
// what it stands before: the user message that came in between, else the turn's end.
export function codexReplyObserver(target) {
  // The message each thread is writing: { id, turn }.
  const open = new Map();
  const cut = (thread, place = {}) => {
    const run = open.get(thread);
    if (!run) return;
    open.delete(thread);
    target.streamCut(run.id, place);
    target.streamEnd(run.id);
  };
  return function observe(message) {
    const params = message?.params;
    try {
      if (message?.method === "item/agentMessage/delta") {
        if (
          typeof params?.itemId === "string" &&
          typeof params.delta === "string" &&
          params.delta
        ) {
          // Another message without the end of the one before: a repeated request.
          open.set(params.threadId, { id: params.itemId, turn: params.turnId });
          target.streamDelta(params.itemId, params.delta, {
            ...(typeof params.threadId === "string" ? { thread: params.threadId } : {}),
            ...(typeof params.turnId === "string" ? { turn: params.turnId } : {}),
          });
        }
      } else if (
        message?.method === "item/completed" &&
        params?.item?.type === "agentMessage" &&
        typeof params.item.id === "string"
      ) {
        // The completed item carries the whole text: the last delta may be missing. A
        // question with choices comes from the history, as a card.
        if (typeof params.item.text === "string" && !readQuestions(params.item.questions))
          target.streamText(params.item.id, params.item.text);
        target.streamEnd(params.item.id);
        if (open.get(params.threadId)?.id === params.item.id)
          open.delete(params.threadId);
      } else if (
        message?.method === "item/started" &&
        params?.item?.type === "userMessage" &&
        typeof params.item.id === "string"
      ) {
        cut(params.threadId, { before: params.item.id });
      } else if (message?.method === "turn/completed") {
        const turn = params?.turn?.id ?? params?.turnId;
        if (params?.turn?.status === "interrupted") cut(params.threadId);
        open.delete(params?.threadId);
        if (typeof turn === "string") target.streamEnd(undefined, { turn });
      }
    } catch {
      /* Streaming is advisory; the native protocol never waits for it. */
    }
  };
}
