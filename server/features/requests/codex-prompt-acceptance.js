import { promptTextHash } from "../chat/delivery-acceptance.js";

// Prompts the TUI submits and still waits to hear about; the oldest is forgotten first.
const maxPrompts = 64;
const imageInputs = new Set(["image", "localImage"]);

function remember(map, key, value) {
  map.delete(key);
  map.set(key, value);
  if (map.size > maxPrompts) map.delete(map.keys().next().value);
}

/**
 * Whether Codex took a prompt the TUI submitted (`turn/start`, `turn/steer`), from
 * the app-server's own messages: its `userMessage` item carries the request's
 * `clientUserMessageId` (`accepted`); a start whose turn completes after a blocking
 * hook and without that item was `dropped`. A blocked steer has no reliable sign and
 * reports nothing; requests without a client id (title generation) are not prompts.
 * Each event names its prompt by the hash of the text the TUI sent (`textHash`), so
 * two prompts submitted before Codex takes either still settle each its own delivery.
 * `onEvent({ kind, at, imageNames: null, imageCount, textHash, reason? })`.
 */
export function codexPromptAcceptance(onEvent) {
  // clientUserMessageId → { threadId, imageCount, start, turnId?, blocked?, reason? }
  const prompts = new Map();
  // A turn/start's RPC id → its clientUserMessageId, until the response names the turn.
  const starts = new Map();
  // A turn/steer's RPC id → its clientUserMessageId, until Codex took or refused it.
  const steers = new Map();
  const pendingStart = (turnId) =>
    typeof turnId === "string"
      ? [...prompts.values()].find((prompt) => prompt.start && prompt.turnId === turnId)
      : undefined;
  const report = (kind, prompt, extra = {}) =>
    onEvent({
      kind,
      at: Date.now(),
      imageNames: null,
      imageCount: prompt.imageCount,
      textHash: prompt.textHash,
      ...extra,
    });
  return {
    /**
     * The prompts sent into the running turn `turnId` that Codex has not taken, oldest
     * first, by text hash. Once that turn is interrupted Codex drops them and the TUI
     * puts their text back into its prompt box; they are forgotten here.
     */
    takeWaiting(threadId, turnId) {
      const waiting = [...prompts].filter(
        ([, prompt]) =>
          !prompt.start &&
          prompt.threadId === threadId &&
          prompt.expectedTurnId === turnId,
      );
      for (const [clientId] of waiting) prompts.delete(clientId);
      return waiting.map(([, prompt]) => prompt.textHash);
    },
    /** A TUI → app-server message. */
    outgoing(message) {
      const { method, params } = message ?? {};
      if (method !== "turn/start" && method !== "turn/steer") return;
      const clientId = params?.clientUserMessageId;
      if (typeof clientId !== "string" || !clientId || !Array.isArray(params.input))
        return;
      const start = method === "turn/start";
      remember(prompts, clientId, {
        threadId: params.threadId,
        imageCount: params.input.filter((input) => imageInputs.has(input?.type)).length,
        textHash: promptTextHash(
          params.input
            .filter((input) => input?.type === "text" && typeof input.text === "string")
            .map((input) => input.text)
            .join("\n"),
        ),
        start,
        ...(start ? {} : { expectedTurnId: params.expectedTurnId }),
      });
      if (message.id !== undefined)
        remember(start ? starts : steers, JSON.stringify(message.id), clientId);
    },
    /** An app-server → TUI message. */
    incoming(message) {
      if (!message || typeof message !== "object") return;
      const { method, params } = message;
      if (method === undefined && message.id !== undefined) {
        const key = JSON.stringify(message.id);
        const prompt = prompts.get(starts.get(key));
        starts.delete(key);
        // A refused steer waits for no turn: the TUI sends it again under a new id.
        if (message.error) prompts.delete(steers.get(key));
        steers.delete(key);
        const turnId = message.result?.turn?.id;
        if (prompt && typeof turnId === "string") prompt.turnId = turnId;
        return;
      }
      if (method === "item/started" && params?.item?.type === "userMessage") {
        const clientId = params.item.clientId;
        const prompt = typeof clientId === "string" && prompts.get(clientId);
        if (!prompt || prompt.threadId !== params.threadId) return;
        prompts.delete(clientId);
        report("accepted", prompt);
        return;
      }
      if (method === "hook/completed" && params?.run?.status === "blocked") {
        const prompt = pendingStart(params.turnId);
        if (!prompt) return;
        prompt.blocked = true;
        const reason = params.run.entries?.find?.(
          (entry) => typeof entry?.text === "string" && entry.text,
        )?.text;
        if (reason) prompt.reason = reason;
        return;
      }
      if (method === "turn/completed") {
        const turnId = params?.turn?.id;
        if (typeof turnId !== "string") return;
        for (const [clientId, prompt] of prompts)
          if (prompt.start && prompt.turnId === turnId) {
            prompts.delete(clientId);
            if (prompt.blocked)
              report("dropped", prompt, prompt.reason ? { reason: prompt.reason } : {});
          }
      }
    },
  };
}
