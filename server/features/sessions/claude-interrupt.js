import fs from "node:fs/promises";

// Enough for the last rows; a partial first line is dropped.
const TAIL_BYTES = 64 * 1024;
// The record of an interrupt comes within the first rows after it.
const APPENDED_BYTES = 4 * 1024 * 1024;
const marker = /^\[Request interrupted by user(?: for tool use)?\]$/;
const text = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content
          .filter((part) => part?.type === "text" && typeof part.text === "string")
          .map((part) => part.text)
          .join("")
      : "";

/** Whether a user row of the transcript is Claude Code's own record of an interrupt. */
export const claudeInterruptRow = (row) =>
  row?.type === "user" && marker.test(text(row.message?.content).trim());

/** The conversation rows in a part of a transcript, oldest first. */
function conversationRows(content) {
  const lines = content.split("\n");
  // The CLI may be in the middle of appending a record.
  lines.pop();
  return lines.flatMap((line) => {
    try {
      const row = JSON.parse(line);
      return row &&
        !row.isSidechain &&
        !row.isMeta &&
        ["user", "assistant"].includes(row.type)
        ? [row]
        : [];
    } catch {
      return [];
    }
  });
}

/** `read({ size, text(from, length) })` with the open transcript. */
async function withTranscript(file, read) {
  const handle = await fs.open(file, "r");
  try {
    const { size } = await handle.stat();
    return await read({
      size,
      async text(from, length) {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, from);
        return buffer.toString("utf8", 0, bytesRead);
      },
    });
  } finally {
    await handle.close();
  }
}

/**
 * Claude Code sends no hook when Esc interrupts a turn; its transcript records a
 * user row "[Request interrupted by user]" instead. Returns that row's time when it
 * is the newest conversation row and newer than `since`, otherwise null.
 */
export function claudeInterruptAt(file, since) {
  return withTranscript(file, async ({ size, text: part }) => {
    const length = Math.min(size, TAIL_BYTES);
    const row = conversationRows(await part(size - length, length)).at(-1);
    const at = claudeInterruptRow(row) ? Date.parse(row.timestamp) : NaN;
    return Number.isFinite(at) && at > since ? at : null;
  });
}

/** The transcript's size in bytes: what is appended from now on starts there. */
export const transcriptEnd = (file) => withTranscript(file, async ({ size }) => size);

/**
 * Whether an interrupt was recorded in what was appended since byte `from`. It need not
 * be the newest row: Claude Code sends the prompts that waited behind the turn on at
 * once, and writes long records of its own after it.
 */
export function claudeInterruptedSince(file, from) {
  return withTranscript(file, async ({ size, text: part }) =>
    conversationRows(
      await part(from, Math.min(Math.max(0, size - from), APPENDED_BYTES)),
    ).some(claudeInterruptRow),
  );
}
