// Account transfer of one Claude Code conversation (see docs/coding-clis.md,
// `transfer`). `fail(key)` throws the session transfer problem named `key`.
import path from "node:path";
import { JsonlHistoryReader } from "../../chat/jsonl-history-reader.js";
import { isIdentityRow, ownsTranscript } from "../../chat/claude-transcript-project.js";

export async function locate({ history, session, id }) {
  return { file: await history.claudeFile(session, id), historyMode: undefined };
}

export const safePath = (relative, file, id) =>
  relative.startsWith(`projects${path.sep}`) && path.basename(file) === `${id}.jsonl`;

export const destination = (entry) => entry;

export const companions = (relative, id) => [
  relative.slice(0, -6),
  path.join("file-history", id),
];

/**
 * Whether `id` is a copy Claude Code made of conversation `source` in this session's
 * project; null while its transcript is still being written.
 */
export async function copyOf({ history, session, id, source }) {
  let reader;
  try {
    const file = await history.claudeFile(session, id);
    reader = await JsonlHistoryReader.open(file);
    const row = await reader.metadata();
    return (
      row.forkedFrom?.sessionId === source && ownsTranscript(row, { session, id, file })
    );
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  } finally {
    await reader?.close();
  }
}

export function validator({ session, id, file, fail }) {
  let meta;
  return {
    record(record) {
      if (!meta && isIdentityRow(record)) meta = record;
    },
    finish() {
      if (!ownsTranscript(meta, { session, id, file })) throw fail("identityMismatch");
    },
  };
}
