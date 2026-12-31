import { startupScreen } from "./claude-startup-prompts.js";

/**
 * What the owner answered by continuing a session with another account: it goes on in
 * the same folder, and that account gets the history (the dialog says so).
 */
const ANSWERS = {
  trust: { choice: "trust", order: ["exit", "trust"] },
  sessionOwner: { choice: "copy" },
  sessionCopy: { choice: "continue" },
};

/** Whether an account switch answers this startup dialog itself. */
export const answeredBySwitch = (dialog) => Object.hasOwn(ANSWERS, dialog || "");

/**
 * The next key towards the switch's answer on the current screen: `{ dialog, selected, key }`,
 * or null when no dialog it answers is open. `Enter` only with the answer selected.
 */
export function switchStep(raw, cwd) {
  const menu = startupScreen(raw, cwd);
  if (!menu || !answeredBySwitch(menu.dialog)) return null;
  const { choice, order = menu.options.map((option) => option.id) } =
    ANSWERS[menu.dialog];
  const from = order.indexOf(menu.selected);
  if (from < 0) return null;
  const distance = order.indexOf(choice) - from;
  return {
    dialog: menu.dialog,
    selected: menu.selected,
    key: distance > 0 ? "Down" : distance < 0 ? "Up" : "Enter",
  };
}
