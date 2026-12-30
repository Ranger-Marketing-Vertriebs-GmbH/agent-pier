// The usage and limit notices Claude Code draws around its composer. Pure screen parsing
// for tui.js.
import { claudeComposerBox } from "../../sessions/claude-composer.js";
import { KNOWN_FAMILIES } from "./model-label.js";

// Claude Code assembles its usage notices at run time and the order of the parts
// is not fixed, so a row counts when it holds one of them anywhere.
const claudeFamily = `(?:${KNOWN_FAMILIES.join("|")})(?: \\d+(?:\\.\\d+)?)?`;
// What a usage limit is named after; "Context limit" or "Time limit" are none.
const claudeKind = `(?:[Uu]sage credit|[Uu]sage|[Ss]ession|[Ww]eekly|5-hour|[Mm]onthly spend|${claudeFamily})`;
const claudeNamed = `(?:${claudeKind} limit|usage credits)`;
const claudeShare = `(?<![\\d.,])(?:100|[1-9][0-9]?)%`;
const claudeNotice = new RegExp(
  [
    `${claudeShare} of your (?:${claudeNamed}|usage)\\b`,
    // A share needs a limit's name: a status line's "12% used · resets" is none.
    `\\b${claudeNamed}\\b[^%]{0,80}?${claudeShare} used\\b`,
    `${claudeShare} used\\b[^%]{0,80}?\\b${claudeNamed}\\b`,
    `\\bApproaching (?:${claudeNamed}|usage(?! \\w))`,
    `\\bYou['’]re close to your ${claudeNamed}\\b`,
    // "org's monthly spend", "weekly Opus": up to four words name the limit.
    `\\bYou['’]ve hit your (?:[^\\s·]+ ){0,4}limit\\b`,
    `\\b(?:${claudeKind}) limit reached\\b`,
    `\\bYou['’]ve reached your ${claudeKind} limit\\b`,
    `\\bYou['’]ve used your included ${claudeFamily} usage for this week\\b`,
  ].join("|"),
);
const claudeWrapUp =
  "Approaching your 5-hour usage limit — Claude will wrap up the current step.";
// Task rows of subagents and slash-command menu rows carry free descriptions.
const claudeTaskRow = /^\s*◯/;
const claudeMenuRow = /^\s*\/\S+\s{2,}/;
// A row ending like this goes on in the next one.
const claudeGoesOn = /(?:·|[Cc]ontinuing on|You['’]ve used)$/;

// The rows a notice may be on, trimmed; a blank string for the free descriptions
// of subagent tasks and slash commands, with the rows a description wraps onto.
function claudeNoticeRows(lines) {
  let described = Infinity;
  return lines.map((line) => {
    if (line.search(/\S/) >= described) return "";
    const menu = claudeMenuRow.exec(line);
    described = menu ? menu[0].length : Infinity;
    return menu || claudeTaskRow.test(line) ? "" : line.trim();
  });
}

// Nothing but its own mark and "You've used" comes before the notice on that row.
const claudeSlotStart = /^([^\w\s]\s+)?(?:You['’]ve used\s+)?/;
// A narrow pane cuts the notice, also inside the limit's name.
const claudeCutShare = new RegExp(`^You['’]ve used ${claudeShare} of your ?([^·]*)…$`);
const claudeLimitNames = [
  ...["usage credits", "usage limit", "session limit", "weekly limit", "5-hour limit"],
  ...["monthly spend limit", ...KNOWN_FAMILIES.map((family) => `${family} limit`)],
];
function claudeCutNotice(text) {
  if (!text.endsWith("…")) return false;
  const shown = text.slice(0, -1).trimEnd();
  if (claudeWrapUp.startsWith(shown) && shown.startsWith("Approaching your 5-hour"))
    return true;
  const name = claudeCutShare.exec(text)?.[1].trimEnd().toLowerCase();
  return (
    name !== undefined &&
    claudeLimitNames.some((known) =>
      known.toLowerCase().startsWith(name.replace(/ \d+(?:\.\d*)?/, "")),
    )
  );
}

const claudeSpinnerRow = /^[^\s❯⏺⎿] \S/;
/**
 * Whether row `last` ends a `⎿` block of the spinner: its tip or the task list, whose
 * further rows are indented to the text. The same block below a prompt or a tool call
 * is transcript.
 */
function claudeSpinnerBlock(lines, last) {
  let row = last;
  while (/^ {5}\s*\S/.test(lines[row] || "")) row--;
  return /^ {2}⎿ /.test(lines[row] || "") && claudeSpinnerRow.test(lines[row - 1] || "");
}

/**
 * The notice on the row directly above the composer's top rule, or "" for none.
 *
 * Claude Code keeps that row for its own hints (effort, "Ctrl+Y to paste …",
 * usage) and draws them right-aligned, ending two cells before the pane's edge;
 * one that does not fit is cut with "…". The transcript ends above it, with a blank
 * row, the spinner (with its tip or task list) or the queue's send-now hint. So a row counts only when it ends
 * at that column, begins with the notice and does not go on from transcript text:
 * a quoted notice is left-aligned, inside a sentence or below its paragraph.
 */
function claudeSlotNotice(lines, top, width, queueHint) {
  const row = (lines[top - 1] || "").trimEnd();
  if (!/^ {2}/.test(row) || row.length !== width - 2) return "";
  const above = lines[top - 2] || "";
  if (
    above.trim() &&
    !claudeSpinnerRow.test(above) &&
    !queueHint(above) &&
    !claudeSpinnerBlock(lines, top - 2)
  )
    return "";
  const value = row.trim();
  const [before, mark = ""] = claudeSlotStart.exec(value);
  // "You've used" belongs to some notices and only leads to others.
  if (claudeNotice.exec(value)?.index <= before.length) return value;
  const text = value.slice(mark.length);
  return text.startsWith(claudeWrapUp) || claudeCutNotice(text) ? value : "";
}

/**
 * The notices on the visible screen `{ raw, pane, lines }`. `queueHint(row)`: whether a
 * row is the send-now hint of the queued prompts (tui.js).
 */
export function limitNotices({ raw, pane, lines }, queueHint) {
  // Claude 2.1.x draws notices on the row above its ruled composer or below it.
  // The transcript and drafts (even multiline drafts) are outside these regions.
  const box = claudeComposerBox(raw, pane);
  if (!box || box.clipped) return [];
  const rows = claudeNoticeRows(lines);
  const joined = (start, end) => rows.slice(start, end + 1).join(" ");
  const slot = claudeSlotNotice(lines, box.top, pane.width, queueHint);
  const warnings = new Set(slot ? [slot] : []);
  // The first row not yet part of a reported notice.
  let floor = box.bottom + 1;
  for (let last = floor; last < rows.length; last++) {
    // The shortest run of rows ending here, so no footer row joins a notice.
    for (let first = last; first >= Math.max(floor, last - 5); first--) {
      if (!rows[first]) break;
      let value = joined(first, last);
      if (value.length > 700) break;
      if (!claudeNotice.test(value) && !value.includes(claudeWrapUp)) continue;
      let start = first;
      let end = last;
      while (start > floor && claudeGoesOn.test(rows[start - 1])) start--;
      while (claudeGoesOn.test(rows[end]) && rows[end + 1]) end++;
      value = joined(start, end);
      if (value.length <= 700) warnings.add(value);
      floor = end + 1;
      last = end;
      break;
    }
  }
  return warnings;
}
