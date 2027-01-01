/**
 * The chat's row for an answer that was interrupted, from the CLI's own record of it:
 * Claude Code's "[Request interrupted by user]", a Codex turn that ended "interrupted",
 * OpenCode's idle message with that outcome. It says that the answer was stopped, not
 * by whom; answer-stops.js adds `by: "owner"` for a stop made in the chat.
 */
export const stoppedRow = (id, extra = {}) => ({
  id,
  role: "note",
  notice: "stopped",
  text: "",
  ...extra,
});
export const isStoppedRow = (row) => row?.notice === "stopped";
