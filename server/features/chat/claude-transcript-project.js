import path from "node:path";

/** The row that names a transcript's conversation and folder. */
export const isIdentityRow = (record) =>
  Boolean(record?.cwd && record.sessionId && !record.isSidechain);

// Claude Code names a project's folder after its path, cuts long names and adds a hash.
const folderName = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200);
/** Whether `file` lies in the folder Claude Code keeps for conversations of `cwd`. */
function inProjectFolder(file, cwd) {
  const folder = path.basename(path.dirname(file));
  const name = folderName(cwd);
  return name.length < 200 ? folder === name : folder.startsWith(name);
}

/**
 * Whether the transcript `file`, whose first identity row is `row`, is conversation
 * `id` of the session's project. Claude Code copies a conversation into a new session
 * id when another account continues it, and with /branch. The copied rows carry
 * `forkedFrom` and keep the folder each was written in, so after a compaction the first
 * one may name a worktree: a copy also belongs to the project when that folder is
 * inside it or when Claude Code keeps the copy with the project. Different paths can
 * share a folder name (`app-web`, `app/web`): a row from such a path is another project.
 */
export function ownsTranscript(row, { session, id, file }) {
  if (!row || row.sessionId !== id) return false;
  if (row.cwd === session.cwd) return true;
  if (!row.forkedFrom || typeof row.cwd !== "string") return false;
  return (
    path.normalize(row.cwd).startsWith(session.cwd + path.sep) ||
    (inProjectFolder(file, session.cwd) &&
      folderName(row.cwd) !== folderName(session.cwd))
  );
}
