/*
 * What every nightly dream's model call shares (agent-dreams.js), whichever runtime the
 * agent runs on: how much of the chats goes in and how they read, and how an answer is
 * taken out of a code fence. What a runtime's memory files look like, its instructions
 * and its answer are its dream format (runtime-services.js dreamFormat).
 */

// Code points of chats one night's call reads, and of one message of them.
export const dreamBudget = 60000;
export const dreamMessageLimit = 2000;
// Code points of the model's one-sentence summary kept in the diary.
export const dreamSummaryLimit = 600;
// The tokens one answer may take.
export const dreamMaxTokens = 8000;

/** The first `limit` code points of `text`. */
export const clip = (text, limit) => [...String(text ?? "")].slice(0, limit).join("");

/** The chats (dream-chats.js) as the model reads them: one block each, oldest first. */
export function chatsInput(chats) {
  const dated = chats
    .map((chat) => ({
      channel: chat.channel,
      person: chat.person ?? "person",
      messages: [...(chat.messages ?? [])].sort((a, b) => a.at - b.at),
    }))
    .filter((chat) => chat.messages.length)
    .sort((a, b) => a.messages[0].at - b.messages[0].at);
  // The newest messages win when the chats exceed the budget, counted in code points
  // as Hermes counts (dreamChats selects within it, so nothing it chose is cut here).
  const all = dated.flatMap((chat, c) => chat.messages.map((m) => ({ c, m })));
  all.sort((a, b) => b.m.at - a.m.at);
  let used = 0;
  const kept = new Set();
  for (const item of all) {
    const size = [...clip(item.m.text, dreamMessageLimit)].length;
    if (used + size > dreamBudget) break;
    used += size;
    kept.add(item.m);
  }
  const blocks = [];
  dated.forEach((chat, c) => {
    const lines = chat.messages
      .filter((m) => kept.has(m))
      .map(
        (m) =>
          `${m.role === "agent" ? "agent" : chat.person}: ${clip(m.text, dreamMessageLimit)}`,
      );
    if (lines.length)
      blocks.push(
        `--- chat ${c + 1} (${chat.channel}, ${chat.person})\n${lines.join("\n")}`,
      );
  });
  return blocks.join("\n\n");
}

/** An answer's text without the code fence some models put around it. */
export const unfenced = (text) => {
  const trimmed = String(text ?? "").trim();
  const fence = trimmed.match(/^```[a-z]*\s*\n([\s\S]*?)\n?```$/i);
  return fence ? fence[1] : trimmed;
};
