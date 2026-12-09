/**
 * Where a key is kept, as one sentence of `messages` ({ vault, file(reason), missing }),
 * or null for no line: file mode, no key, or a storage this app does not know. The
 * agents' service keys (Telegram bot tokens, Deepgram, Brave) use it directly; provider
 * keys through keyStorageLine (key-storage.js).
 */
export function serviceKeyStorageLine(storage, reason, messages) {
  if (storage === "vault") return messages.vault;
  if (storage === "file") return messages.file(reason);
  if (storage === "missing") return messages.missing;
  return null;
}
