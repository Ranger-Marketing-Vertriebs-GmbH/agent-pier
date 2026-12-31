// The two questions Claude Code (read with 2.1.358) asks when a conversation that another
// account started is resumed: what to do with it, and whether its history may be
// copied. Both default to leaving. They appear below the conversation, after Claude
// Code has already reported the old session id.
import { stripVTControlCharacters } from "node:util";

const panel = /^\s*▔{20,}\s*$/;
const DIALOGS = [
  {
    dialog: "sessionOwner",
    screen:
      /^This session belongs to another account [^❯]*?(❯ )?Exit Claude Code (❯ )?Change login (❯ )?Copy to [^❯]+ and continue enter to confirm · esc to exit$/i,
    options: [
      { id: "exit", label: "Exit Claude Code" },
      // Leads to a sign-in that only the terminal can finish.
      { id: "login", label: "Change login", terminalOnly: true },
      { id: "copy", label: "Copy and continue" },
    ],
  },
  {
    dialog: "sessionCopy",
    screen:
      /^Copy this session to [^❯]+\? Continuing this conversation in a new account shares its history[^❯]* (❯ )?Continue (❯ )?Go Back enter to confirm · esc to cancel$/i,
    options: [
      { id: "continue", label: "Continue" },
      { id: "cancel", label: "Go Back" },
    ],
  },
];

/** `{ dialog, selected, options }` of the question that ends the screen, or null. */
export function accountDialog(raw) {
  if (typeof raw !== "string" || raw.length > 64000) return null;
  const lines = stripVTControlCharacters(raw).replaceAll("\u00a0", " ").split("\n");
  const top = lines.findLastIndex((line) => panel.test(line));
  if (top < 0) return null;
  const text = lines
    .slice(top + 1)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  for (const { dialog, screen, options } of DIALOGS) {
    const marks = screen.exec(text)?.slice(1);
    if (!marks) continue;
    const chosen = options.filter((_option, index) => marks[index]);
    return chosen.length === 1 ? { dialog, selected: chosen[0].id, options } : null;
  }
  return null;
}
