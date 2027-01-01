import { personsMessage } from "./conversation-turns.js";

const maxLength = 120;
// Suggestions of chats nobody writes in any more are forgotten oldest first.
const maxChats = 500;
// Control and invisible formatting characters, line breaks among them; the two
// joiners that Persian text and emoji need are fine.
const unprintable = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;
// A chat command or Markdown, which no person types as a plain reply.
const markup = /^[/[(<#*>|-]|\*\*/;

/** `value` as a suggestion a composer may offer: one short line of plain text, or null. */
export function suggestionText(value) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || [...text].length > maxLength) return null;
  return unprintable.test(text) || markup.test(text) ? null : text;
}

/**
 * The next message a runtime suggests in a chat (a "suggestion" run event,
 * runtimes/agent-runtime.js), for the composers that show it (conversation-feeds.js).
 * In memory only: never in the history, a log or a notification. It belongs to the
 * turn it follows, so `of` answers it only while that turn is the chat's latest, a
 * person wrote it and nothing waits to be sent.
 */
export class ChatSuggestions {
  constructor(service) {
    this.service = service;
    this.chats = new Map();
  }
  /** Takes the runtime's `{ runId, text }` for `conversation`. */
  offer(conversation, { runId, text: value } = {}) {
    const text = suggestionText(value);
    if (!text || typeof runId !== "string") return;
    this.chats.delete(conversation.id);
    const key = conversation.runtimeSessionKey;
    this.chats.set(conversation.id, { key, runId, text });
    if (this.chats.size > maxChats) this.chats.delete(this.chats.keys().next().value);
    this.service.feeds?.suggest(conversation.id);
  }
  /** Run `runId` of the chat reported something: a suggestion for another one goes. */
  follow(conversationId, runId) {
    const held = this.chats.get(conversationId);
    if (!held || held.runId === runId) return;
    this.chats.delete(conversationId);
    this.service.feeds?.suggest(conversationId);
  }
  /** The chat's current suggestion, `{ runId, text }`, or null. */
  of(conversationId) {
    const held = this.chats.get(conversationId);
    if (!held) return null;
    if (this.current(conversationId, held)) return { runId: held.runId, text: held.text };
    this.chats.delete(conversationId);
    return null;
  }
  current(conversationId, { key, runId }) {
    const { store, ledger, queued, teams } = this.service;
    let conversation;
    try {
      conversation = store.getConversation(conversationId);
    } catch {
      return false;
    }
    if (conversation.archivedAt || conversation.userReleased) return false;
    if (conversation.runtimeSessionKey !== key) return false;
    const request = ledger.latestRequest(conversationId);
    const attempt = request && ledger.attemptFor(request.id);
    if (!attempt || (attempt.id !== runId && attempt.runtimeRunId !== runId))
      return false;
    return (
      personsMessage(teams?.store.context(request.id)) && !queued.get(conversationId)
    );
  }
}
