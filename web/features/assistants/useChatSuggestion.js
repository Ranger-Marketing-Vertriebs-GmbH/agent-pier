import { useEffect, useState } from "react";

// The suggestion put away in each chat, by the run it followed: the chat opened again
// does not bring it back.
const putAway = new Map();

/**
 * The chat feed's suggested next message after one of its frames: the new one, null
 * once it is over, or undefined when the frame is another (conversation-feeds.js).
 */
export function nextSuggestion(frame) {
  if (frame?.type !== "suggestion") return undefined;
  const { runId, text } = frame;
  return typeof runId === "string" && typeof text === "string" && text
    ? { runId, text }
    : null;
}

/**
 * What the composer offers of `suggestion` ({ runId, text } or null, the chat feed's):
 * `offered`, its text while the field is `empty` and the agent `idle`, else null; and
 * `dismiss()`, which puts it away until the next one. A message being sent (`busy`)
 * uses it up as well, so it never returns before the server takes it back.
 */
export default function useChatSuggestion(
  conversationId,
  suggestion,
  { empty, idle, busy },
) {
  const [, render] = useState(0);
  const runId = suggestion?.runId ?? null;
  const dismiss = () => {
    if (!runId || putAway.get(conversationId) === runId) return;
    putAway.set(conversationId, runId);
    render((count) => count + 1);
  };
  useEffect(() => {
    if (busy) dismiss();
  });
  const shown = runId && empty && idle && !busy && putAway.get(conversationId) !== runId;
  return { offered: shown ? suggestion.text : null, dismiss };
}
