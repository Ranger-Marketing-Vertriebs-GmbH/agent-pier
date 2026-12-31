import fs from "node:fs";
import { stripVTControlCharacters } from "node:util";

/** Claude Code 2.1.358 while a second account resumes a conversation, by pane width. */
export const switchFrames = JSON.parse(
  fs.readFileSync(
    new URL("./claude-2.1.358-account-switch.json", import.meta.url),
    "utf8",
  ),
);
/** The question of `frame` with `label` selected instead, without colors. */
export function selected(frame, label) {
  const rows = stripVTControlCharacters(switchFrames[frame].raw).split("\n");
  const top = rows.findLastIndex((row) => /^▔+$/.test(row));
  let found = false;
  const moved = rows.map((row, index) => {
    if (index <= top) return row;
    const bare = row.replace("❯", " ");
    if (found || !bare.trim().startsWith(label)) return bare;
    // The explanation above the options starts with "Continuing".
    if (label === "Continue" && bare.trim() !== label) return bare;
    found = true;
    return bare.replace(/^ {4}/, "  ❯ ");
  });
  if (!found) throw new Error(`No option ${label}`);
  return moved.join("\n");
}
