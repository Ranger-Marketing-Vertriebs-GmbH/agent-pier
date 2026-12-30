// How AgentPier reads the Claude Code terminal: activity, composer, model picker
// and limit warnings. Pure screen parsing; the shared callers dispatch here.
import {
  claudeComposerBox,
  claudePlaceholder,
  colorlessScreen,
} from "../../sessions/claude-composer.js";
import {
  claudeChipsOnly,
  claudeImageDraft,
  waitForClaudeImages,
} from "../../sessions/claude-image-paste.js";
import { startupScreen } from "../../requests/claude-startup-prompts.js";
import { addedFolders } from "../../requests/claude-added-folder.js";
import {
  KNOWN_FAMILIES,
  displayedLabel,
  footerNamesModel,
  headerLabel,
  leadingLabel,
} from "./model-label.js";
import {
  clean,
  nativePromptRow,
  numberedOptions,
  pickerFooter,
  pickerMenu,
  pickerTitle,
  plain,
  promptBlocking,
  promptFooterHints,
  promptRow,
  styledLines,
  unknownComposer,
} from "../tui-screen.js";

const border = (line) => /^\s*[─━]{8,}\s*$/.test(line);
const agentRow =
  /^\s*◯\s+\S[^\n]*(?:\s{2,}\d+[hms](?:\s+\d+[ms]){0,2}|\s+\d+[hms](?:\s+\d+[ms]){0,2}\s+·\s+↓\s+[\d.]+[kKmM]?\s+tokens)\s*$/;

const selectedOption = /^\s*❯\s*\d+\.\s+\S/;
const option = /^\s*(?:❯\s*)?\d+\.\s+\S/;

/**
 * Claude's own question dialog in place of the composer (a permission, the plan's
 * "Ready to code?", AskUserQuestion): a question, then numbered options with one
 * selected. Only read when no composer is on screen, so transcript text never counts.
 */
export function questionDialog(lines) {
  const bottom = lines.slice(-24);
  const selected = bottom.findLastIndex((line) => selectedOption.test(line));
  if (selected < 0) return false;
  return (
    bottom.filter((line) => option.test(line)).length >= 2 &&
    bottom.slice(0, selected).some((line) => /\?\s*$/.test(line))
  );
}

/** `{ lines, original }`: the last screen rows, plain and styled. */
export function activity({ lines, original }) {
  const prompt = nativePromptRow(lines);
  // Claude keeps the composer between rules, with live task controls below it.
  const lowerBorder =
    prompt < 0
      ? -1
      : lines.findIndex(
          (line, index) => index > prompt && index < prompt + 8 && border(line),
        );
  if (prompt < 0 || !border(lines[prompt - 1] || "") || lowerBorder < 0)
    return { state: questionDialog(lines) ? "waiting" : "unknown" };
  const nativeFooter = lines.slice(lowerBorder + 1).join("\n");
  // Narrow panes clip the footer hint, so the task panel header counts too.
  const panel = lines.findIndex(
    (line, index) => index > lowerBorder && /^\s*⏺\s+main\s*$/.test(line),
  );
  // The shell counter lasts for the task's lifetime and does not animate.
  if (/(?:^|·\s+)[1-9]\d*\s+shells?(?:\s+·|$)/m.test(nativeFooter))
    return { state: "working" };
  if (panel >= 0 || /↓ to manage/.test(nativeFooter)) {
    // Narrow rows replace the description column with a token counter.
    const agents = original.filter(
      (line, index) =>
        index > lowerBorder &&
        agentRow.test(lines[index]) &&
        /\x1b\[(?:\d+;)*38;/.test(line),
    );
    if (agents.length) return { state: "working", evidence: agents.join("\n") };
    // Listed agents in a layout this parser does not know must not read as ready.
    if (panel >= 0 && lines.some((line, index) => index > panel && /^\s*◯\s/.test(line)))
      return { state: "unknown" };
  }
  // The task panel may push the composer up; measure from where the panel starts.
  if (prompt < (panel >= 0 ? panel : lines.length) - 10) return { state: "unknown" };
  // Newer Claude versions expose interruption in the footer and may omit the
  // spinner timer or place effort/queued-input rows between it and the composer.
  if (/\besc to interrupt\b/i.test(nativeFooter)) {
    const status = lines.findLastIndex(
      (line, index) =>
        index < prompt - 1 &&
        index >= prompt - 12 &&
        /^[✻✽✶✳✢·*]\s+[^\n]{1,120}…/.test(line.trim()) &&
        /\x1b\[(?:\d+;)*38;/.test(original[index] || ""),
    );
    // Preserve color animation too: tool waits can leave the visible text fixed.
    return {
      state: "working",
      evidence: status >= 0 ? original[status] : nativeFooter,
    };
  }
  // Older modes expose a timed animated row directly above the composer.
  let index = prompt - 2;
  while (index >= 0 && !lines[index].trim()) index--;
  const status = lines[index]?.trim() || "";
  if (
    /^[✻✽✶✳✢·*]\s+[^\n]{1,120}…\s*\(\d+(?:h\s+\d+m\s+\d+s|m\s+\d+s|s)\s*[·•]/.test(
      status,
    ) &&
    /\x1b\[(?:\d+;)*38;/.test(original[index] || "")
  )
    return { state: "working", evidence: status, animated: true };
  return { state: "idle" };
}

/** `{ raw, lines, row, line, plain, pane }`: the screen around the cursor row. */
export function composer({ raw, lines, row, line, plain: text, pane }) {
  const rule = "─".repeat(pane.width || 0);
  if (
    !rule ||
    clean(lines[row - 1] || "") !== rule ||
    clean(lines[row + 1] || "") !== rule ||
    !text.startsWith("❯ ")
  )
    return unknownComposer();
  if (
    pane.cursorX === 2 &&
    (text === "❯ " ||
      (text === "❯  " && /\x1b\[7m(?:\x1b\[39m)? /.test(line)) ||
      claudePlaceholder(line, pane, { footer: lines[row + 2], screen: raw }))
  )
    return { state: "empty", text: "" };
  // Claude's own cursor cell, or the native terminal cursor after plain text.
  // Colored Claude resets the prompt character's color first; NO_COLOR and
  // FORCE_COLOR=0 emit no styling besides the cursor cell.
  const reset = colorlessScreen(raw) ? "" : "\x1b[39m";
  const draft = line.startsWith(`${reset}❯`)
    ? (/^❯ ([^\x1b]+)\x1b\[7m \x1b\[0m$/.exec(line.slice(reset.length))?.[1] ??
      /^❯[ \u00a0]([^\x1b]+)$/.exec(line.slice(reset.length))?.[1])
    : undefined;
  if (
    draft &&
    !/\[Pasted|[\x00-\x1f\x7f-\x9f]/.test(draft) &&
    pane.cursorX === 2 + draft.length &&
    pane.cursorX < pane.width - 1
  )
    return { state: "text", text: draft };
  return unknownComposer();
}

// Claude Code folds older models under an unnumbered expander row,
// "▸   More models" ("▾" once open), whose models follow it numbered on.
const expanderRow = /^\s*(❯)?\s*([▸▾])\s+More models\s*$/;
const numberedRow = /^\s*[❯›>]?\s*\d+\.\s+\S/;

/** The open native picker: its lines, title row and footer, or null. */
function pickerScreen(raw) {
  const lines = styledLines(raw);
  const found = pickerTitle(lines, (title) => title === "Select model");
  if (!found) return null;
  // The native dialog footer must be the last content on screen. A model menu
  // quoted in an assistant response still has the real composer below it.
  // Claude wraps both its controls and descriptions at mobile terminal widths.
  const footer = pickerFooter(lines, found.start);
  return footer ? { lines, ...found, footer } : null;
}

/**
 * The "More models" row of the open picker: its place in the arrow-key order
 * (`position`), whether it is open and whether it has the focus. Null without one.
 */
function expander(screen) {
  if (!screen) return null;
  let position = 0;
  for (let i = screen.start + 1; i < screen.lines.length; i++) {
    const text = screen.lines[i].text;
    const row = expanderRow.exec(text);
    if (row) return { position, expanded: row[2] === "▾", focused: !!row[1] };
    if (numberedRow.test(text)) position++;
  }
  return null;
}

function moreModels(raw) {
  return expander(pickerScreen(raw));
}

function parsePicker(raw) {
  const screen = pickerScreen(raw);
  if (!screen) return null;
  const { lines, start, kind, footer } = screen;
  let selectKey = "Enter";
  if (/s to use this session only/i.test(footer)) selectKey = "s";
  if (/enter to save/i.test(footer) && selectKey !== "s") return null;
  // The expander has the focus: Enter opens or closes it, no model is selected.
  if (/enter to (?:expand|collapse)/i.test(footer)) return null;
  const {
    options,
    selected,
    current: named,
  } = numberedOptions(lines, start, kind, {
    wrapped: true,
  });
  // The expander takes one arrow-key step between the models above and below it.
  const more = expander(screen);
  if (more)
    for (const [index, option] of options.entries())
      option.position = index < more.position ? index : index + 1;
  // The "Default (recommended)" row starts its description with the model it
  // stands for ("Opus 5.5 · Best for …").
  const described = options
    .find((option) => option.current)
    ?.description.match(leadingLabel)?.[1];
  const current = named && !displayedLabel.test(named) && described ? described : named;
  return pickerMenu(raw, {
    title: lines[start].text.trim(),
    kind,
    options,
    selected,
    current,
    selectKey,
  });
}

/** A picker that would only change the default model, never this session's. */
function unsupportedPicker(raw) {
  const lines = styledLines(raw);
  const title = lines.findLastIndex((line) => line.text.trim() === "Select model");
  const footer = pickerFooter(lines, title);
  return (
    title >= 0 &&
    !!footer &&
    /enter to save/i.test(footer) &&
    !/s to use this session only/i.test(footer)
  );
}

// What Claude prints after a change. 2.1.352 names the alias and the id, wrapped on
// narrow panes: "Model set to sonnet (claude-sonnet-5-5) for this session only".
const modelChange =
  /(?:^|\n)[^A-Za-z0-9\n]*(?:(?:Set model to|Current model:)\s+([^\n]+)|Model set to\s+\S+\s+\((claude-[a-z0-9.-]+(?:\[1m\])?)\))/g;
// A clipped row or one another notice was drawn into ("Fabl… · ✔ Update installed")
// is no model name.
const modelText = /^[A-Za-z][\w.\-/:@ ]*(?:\[1m\])?(?: \([^()·…]*\))*$/;

/** "claude-sonnet-5-5[1m]" as Claude Code displays it: "Sonnet 5.5 (1M context)". */
function displayedId(id) {
  const parts = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/.exec(id);
  if (!parts) return id;
  const [, family, major, minor, extended] = parts;
  return `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor ? `.${minor}` : ""}${extended ? " (1M context)" : ""}`;
}

function currentModel(raw) {
  const text = plain(raw);
  const header = text.match(headerLabel)?.[1]?.trim();
  if (header) return header;
  const change = [...text.matchAll(modelChange)].at(-1);
  if (!change) return null;
  if (change[2]) return displayedId(change[2]);
  const name = change[1]
    .replace(
      /\s+(?:for this session only|and saved as your default\b|with .+ effort).*$/,
      "",
    )
    .trim();
  return modelText.test(name) ? name : null;
}

function promptReady(raw) {
  const lines = styledLines(raw);
  if (pickerFooter(lines)) return false;
  const { index, footerText } = promptRow(lines);
  // Between its two rules the composer is live: the transcript above it and the draft
  // inside may quote a dialog, so only the rows below can block. Without the rules the
  // whole screen counts; a numbered row is a dialog's option, not the composer.
  const bottom =
    border(lines[index - 1]?.text || "") && !selectedOption.test(lines[index].text)
      ? lines.findIndex((line, row) => row > index && border(line.text))
      : -1;
  const live = lines
    .slice(bottom + 1)
    .map((line) => line.text)
    .join("\n");
  if (promptBlocking.test(live)) return false;
  const hasFooter =
    promptFooterHints.test(footerText) ||
    /shift\+tab|bypass permissions/i.test(footerText) ||
    footerNamesModel.test(footerText);
  if (index < 0 || index < lines.length - 10 || !hasFooter) return false;
  return true; // Alt+P preserves even a non-empty native draft.
}

/**
 * The model behind the name Claude Code displays, for a reload: an exact id, else a
 * label such as "Fable 5.2" or "Opus 4.7 (1M context)".
 *
 * An id that names the label's model exactly is kept as it is (a dated release, an
 * extended context the label does not show): first the model of the last response
 * (`observed`), then the one the session was launched with (`fallback`). Neither
 * needs to match: right after `/model`, and in a session without a response, the
 * last response names another model or none. The label then gives the id by the rule
 * Claude models follow since generation 4, `claude-<family>-<major>-<minor>`. A label
 * without a minor version ("Opus 4") or of an older generation has no such id and
 * stays unresolved unless an id confirms it. The family is whatever word the CLI
 * names (model-label.js), not one of a list.
 */
function resolveDisplayed(displayedModel, { observed, fallback, identifier }) {
  const exact = identifier(displayedModel);
  if (exact) return { modelId: exact };
  const label = displayedLabel.exec(String(displayedModel));
  if (!label) return undefined;
  const [, family, major, minor, extendedLabel] = label;
  const canonical = `claude-${family.toLowerCase()}-${major}${minor ? `-${minor}` : ""}`;
  const names = (id) => {
    const extended = id.endsWith("[1m]");
    const base = extended ? id.slice(0, -4) : id;
    const date = base.startsWith(canonical + "-") ? base.slice(canonical.length + 1) : "";
    return (base === canonical || /^\d{8}$/.test(date)) && (!extendedLabel || extended);
  };
  for (const id of [observed, identifier(fallback)])
    if (id && names(id)) return { modelId: id };
  if (minor && Number(major) >= 4)
    return { modelId: `${canonical}${extendedLabel ? "[1m]" : ""}` };
  return undefined;
}

export const modelPicker = {
  openKeys: [{ keys: ["M-p"] }],
  parse: parsePicker,
  current: currentModel,
  promptReady,
  unsupported: unsupportedPicker,
  moreModels,
  resolveDisplayed,
};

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
const claudeSlotStart = /^(?:[^\w\s]\s+)?(?:You['’]ve used\s+)?/;

/**
 * The notice on the row directly above the composer's top rule, or "" for none.
 *
 * Claude Code keeps that row for its own hints (effort, "Ctrl+Y to paste …",
 * usage) and draws them right-aligned, ending two cells before the pane's edge;
 * one that does not fit is cut with "…". The transcript ends above it, with a blank
 * row, the spinner or the queue's send-now hint. So a row counts only when it ends
 * at that column, begins with the notice and does not go on from transcript text:
 * a quoted notice is left-aligned, inside a sentence or below its paragraph.
 */
function claudeSlotNotice(lines, top, width) {
  const row = (lines[top - 1] || "").trimEnd();
  if (!/^ {2}/.test(row) || row.length !== width - 2) return "";
  const above = lines[top - 2] || "";
  if (above.trim() && !/^[^\s❯⏺⎿] \S/.test(above) && !queueHint(above)) return "";
  const value = row.trim();
  const start = claudeSlotStart.exec(value)[0].length;
  return claudeNotice.exec(value)?.index === start ? value : "";
}

/** `{ raw, pane, lines }`: the visible screen. */
export function limitWarning({ raw, pane, lines }) {
  // Claude 2.1.x draws notices on the row above its ruled composer or below it.
  // The transcript and drafts (even multiline drafts) are outside these regions.
  const box = claudeComposerBox(raw, pane);
  if (!box || box.clipped) return [];
  const rows = claudeNoticeRows(lines);
  const joined = (start, end) => rows.slice(start, end + 1).join(" ");
  const slot = claudeSlotNotice(lines, box.top, pane.width);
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

/**
 * `{ raw, styled, lines, row, pane, hashes }`: the hashes of the prompts Claude Code
 * queued; multi-row and clipped entries read as none.
 *
 * Claude Code 2.1.335 draws queued prompts at the end of the transcript, above
 * the spinner: rows `❯ text` in gray (wrapped and multi-line entries continue
 * indented), usually under a "⎿  Queued · ctrl+x ctrl+s to send now" hint. A
 * prompt Claude took keeps the same `❯` but white text, so a colored pane tells
 * the two apart by the text color alone. Without color only the hint does: it
 * sits right below the last queued entry.
 */
export function queuedInputs({ raw, styled, lines, row, pane, hashes }) {
  // Narrow panes truncate the placeholder ("Press up to edit queu…").
  if (
    !claudePlaceholder(styled[row], pane, {
      queued: true,
      footer: styled[row + 2],
      screen: raw,
    })
  )
    return [];
  const screen = { rows: lines.map(plain), cells: styledLines(raw) };
  const colorless = colorlessScreen(raw);
  const bottom = queueBottom(screen, row - 2, colorless);
  if (bottom.row < 0) return [];
  // Without color a queued row looks like a sent one: only the hinted row counts.
  const values = colorless
    ? bottom.hinted && /^❯ \S/.test(screen.rows[bottom.row])
      ? [screen.rows[bottom.row].slice(2).trimEnd()]
      : []
    : claudeQueue(screen, bottom.row);
  return hashes(values, pane, pane.width - 2);
}

const gray = "2;153;153;153";
const sendNow = "ctrl+x ctrl+s to send now";
// "⎿  Queued · <chord> to send now" below the last entry; narrow panes show the
// chord alone and truncate it.
const queueHint = (row) => {
  const text = row.trim();
  return (
    /^(?:[^\s❯]\s+)?Queued · \S.* to send now$/.test(text) ||
    text === sendNow ||
    (text.length > 4 && text.endsWith("…") && sendNow.startsWith(text.slice(0, -1)))
  );
};
// Every visible cell from `from` on is gray; the cells must spell the plain row
// (a hyperlink or other control sequence leaves the row unread).
function grayFrom({ rows, cells }, index, from) {
  const line = cells[index];
  if (!line || line.text.trimEnd() !== rows[index].trimEnd()) return false;
  const visible = line.cells.slice(from).filter((cell) => cell.ch.trim());
  return visible.length > 0 && visible.every((cell) => cell.fg === gray);
}
const queuedHead = (screen, index) =>
  /^❯ \S/.test(screen.rows[index] || "") && grayFrom(screen, index, 0);
const queuedContinuation = (screen, index) =>
  /^ {2}\S/.test(screen.rows[index] || "") &&
  !queueHint(screen.rows[index]) &&
  grayFrom(screen, index, 0);

/**
 * The last row of the queue, walking up from `start` (above the prompt box) over
 * the effort hint, blank rows, at most one spinner row and the send-now hint.
 * Any other row (a reply, a sent prompt) ends the search: the queue is the tail.
 */
function queueBottom(screen, start, colorless) {
  let other = false;
  for (let index = start; index >= 0; index--) {
    const text = screen.rows[index];
    if (!text.trim()) continue;
    if (queueHint(text)) return { row: index - 1, hinted: true };
    if (/^\s/.test(text)) continue;
    if (!colorless && queuedHead(screen, index)) {
      let end = index;
      while (queuedContinuation(screen, end + 1)) end++;
      return { row: end, hinted: false };
    }
    // The spinner ("✢ Clauding…"); a reply (⏺) or a prompt (❯) is no spinner.
    if (other || !/^[^\s❯⏺] \S/.test(text)) break;
    other = true;
  }
  return { row: -1 };
}

/** Queued entries ending at `start`, top-down; multi-row entries stay unknown. */
function claudeQueue(screen, start) {
  const values = [];
  let continued = false;
  for (let index = start; index >= 0; index--) {
    if (!screen.rows[index].trim()) {
      // A blank row may separate entries; a wider gap ends the queue region.
      if (continued || !screen.rows[index - 1]?.trim()) return values;
      continue;
    }
    if (queuedContinuation(screen, index)) {
      continued = true;
      continue;
    }
    if (!queuedHead(screen, index)) break;
    // A wrapped row and an embedded newline look alike: never confirm either.
    if (!continued) values.unshift(screen.rows[index].slice(2).trimEnd());
    continued = false;
  }
  return values;
}

/** A startup screen (folder trust, …) holds input until AgentPier answers it. */
/** Local commands that send no submit event; delivery confirms them by screen. */
export const localCommands = [
  "cost",
  "status",
  "clear",
  "compact",
  "context",
  "help",
  "model",
  "config",
];

export const blockingScreen = (raw, { cwd, started, session }) =>
  startupScreen(raw, cwd, { started, folders: addedFolders(session) });

/**
 * Claude Code shows pasted image paths as chips: one paste for every image, and
 * drafts compared with the chips in place of the paths.
 */
export const images = {
  pathText: (file) => file,
  wait: waitForClaudeImages,
  draft: claudeImageDraft,
  chipsOnly: claudeChipsOnly,
};
