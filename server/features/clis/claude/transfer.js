// Account transfer of one Claude Code conversation (see docs/coding-clis.md,
// `transfer`). `fail(key)` throws the session transfer problem named `key`.
import path from "node:path";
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
