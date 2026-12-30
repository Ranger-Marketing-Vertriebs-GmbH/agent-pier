// How AgentPier reads the OpenCode 2 terminal: composer, prompt box, queued prompts and,
// when no server report is available, activity. Pure screen parsing; the shared callers
// dispatch here.
import { parse } from "jsonc-parser";
import { clean, unknownComposer } from "../tui-screen.js";

/** The top of the start screen's logo, whose two halves a narrow terminal stacks. */
const LOGO = /█▀▀█ █▀▀█ █▀▀█ █▀▀▄/;

/** The text a row draws after its bar in one style, the default or the theme's. */
const barText = (row) =>
  /┃(?:\x1b\[[\d;]*m)* {2}(?:\x1b\[[\d;]*m)*([^\x1b]*)/.exec(row)?.[1].trimEnd() ?? "";

const permissionAsked = (lines) =>
  lines.slice(-14).some((row) => /^ *┃ +△ Permission required *$/.test(row));
/** A question form's key hints, which may wrap on a narrow screen. */
const questionAsked = (lines) => {
  const end = lines.slice(-6).join(" ");
  return /┃/.test(end) && /↑↓/.test(end) && /\besc\s+dismiss\b/.test(end);
};
/**
 * A dialog names `esc` right of its title (model, command, session, notices), in the
 * theme's muted colour. Any 24-bit colour but white counts, because that colour differs
 * by theme; a transcript row of the same shape would hold typed input too.
 */
const dialogHeader = (row) =>
  /38;2;(?!255;255;255m)[\d;]+mesc\x1b/.test(row) &&
  /^ {2,}\S.*\S {4,}esc *$/.test(clean(row));

/**
 * Whether `row` draws the empty composer's placeholder: in the theme's muted colour,
 * which the box's agent line (`agent`) also gives its `·`. Typed text has another.
 */
const placeholderShown = (row, agent) => {
  const muted = /(38;2;[\d;]+m)(?:\x1b\[[\d;]*m)*·/.exec(agent)?.[1];
  return Boolean(muted) && row.includes(`${muted}Ask anything… `);
};

/** `{ lines, original }`: the last screen rows, stripped and with their styles. */
export function activity({ lines, original }) {
  if (
    (permissionAsked(lines) && /Allow once/.test(lines.slice(-8).join("\n"))) ||
    questionAsked(lines)
  )
    return { state: "waiting" };
  if (original.some(dialogHeader)) return { state: "unknown" };
  // The prompt box ends above the footer: `Agent · Model`, its edge, the footer.
  const edge = lines.findLastIndex((line) => /^ *╹▀/.test(line));
  if (edge < 0 || edge < lines.length - 12 || !/┃\s+[^·\n]+·\s+\S/.test(lines[edge - 1]))
    return { state: "unknown" };
  const footer = (lines[edge + 1] ?? "").trim();
  if (/\besc\s+(?:again to )?interrupt\b/.test(footer))
    return { state: "working", evidence: footer };
  // A narrow footer names the folder and the context used, without the key hints.
  if (/\bctrl\+p\s+commands\b|\(\d+%\)$|^~/.test(footer)) return { state: "idle" };
  return { state: "unknown" };
}

/** `{ lines, row, line, plain, pane }`: the screen around the cursor row. */
export function composer({ lines, row, line, plain: text, pane }) {
  const prefix = /^( *)┃  /.exec(text);
  if (!prefix) return unknownComposer();
  const indent = prefix[1];
  const blank = (value) => clean(value || "").trimEnd() === `${indent}┃`;
  if (
    !blank(lines[row - 1]) ||
    !blank(lines[row + 1]) ||
    !clean(lines[row + 2] || "").startsWith(`${indent}┃  `) ||
    !/^[^·\x00-\x1f\x7f-\x9f]+ · \S/.test(
      clean(lines[row + 2] || "").slice(indent.length + 3),
    ) ||
    !clean(lines[row + 3] || "").startsWith(`${indent}╹▀▀▀`)
  )
    return unknownComposer();
  const start = indent.length + 3;
  const draft = barText(line);
  if (
    draft &&
    !/\[Pasted|[\x00-\x1f\x7f-\x9f]/.test(draft) &&
    pane.cursorX === start + draft.length &&
    text.slice(start, start + draft.length) === draft &&
    /^ *$/.test(text.slice(start + draft.length)) &&
    pane.cursorX < pane.width - 1
  )
    return { state: "text", text: draft };
  if (pane.cursorX !== start) return unknownComposer();
  const content = text.slice(start).trimEnd();
  if (!content || placeholderShown(line, lines[row + 2]))
    return { state: "empty", text: "" };
  return unknownComposer();
}

/** OpenCode shows no limit warnings AgentPier relays. */
export const limitWarning = () => [];

/** The grey level of a row's bar, when the bar is grey. */
const greyBar = (row) => {
  const match = /38;2;(\d+);\1;\1m(?:\x1b\[48;2;[\d;]+m)?┃/.exec(row);
  return match ? Number(match[1]) : null;
};

/**
 * `{ styled, lines, row, pane, hashes }`: the hashes of the prompts OpenCode has not
 * delivered yet. It draws their bar in the theme's border colour, a delivered prompt's in
 * its agent's. Only a grey border can be told apart, so under a coloured theme nothing
 * reads as queued. Tool output has a bar in the pane's own background, grey too.
 */
export function queuedInputs({ styled, lines, row, pane, hashes }) {
  const background = Number(
    /48;2;(\d+);\1;\1m(?:\x1b\[[\d;]*m)*$/.exec(styled[row] ?? "")?.[1] ?? 0,
  );
  const blank = (value) => /^\s*┃\s*$/.test(value || "");
  const values = [];
  for (let i = 1; i < row - 3; i++) {
    const grey = greyBar(styled[i]);
    if (grey === null || Math.abs(grey - background) < 16) continue;
    if (!blank(lines[i - 1]) || !blank(lines[i + 1])) continue;
    const value = lines[i].replace(/^\s*┃ {2}/, "").trimEnd();
    if (value && barText(styled[i]) === value) values.push(value);
  }
  return hashes(values, pane);
}

/**
 * `{ raw, pane }`: the prompt box at the cursor (`empty` or `draft` with its `rows`),
 * `dialog` for a permission, question or selection dialog, otherwise `unknown`.
 */
export function promptState({ raw, pane }) {
  const rows = raw.split("\n").slice(0, pane.height);
  const lines = rows.map(clean);
  const cursor = pane.cursorY;
  const dialog =
    permissionAsked(lines) || questionAsked(lines) || rows.some(dialogHeader);
  const unreadable = () => (dialog ? { state: "dialog" } : { state: "unknown" });
  // Prefer the active prompt to old permission output in the transcript.
  const prefix = /^( *)┃  /.exec(lines[cursor] || "");
  if (!prefix) return unreadable();
  const indent = prefix[1];
  const border = `${indent}┃`;
  let top = cursor,
    bottom = cursor;
  while (
    top > 0 &&
    lines[top - 1].startsWith(border) &&
    lines[top - 1].trimEnd() !== border
  )
    top--;
  while (
    bottom + 1 < lines.length &&
    lines[bottom + 1].startsWith(border) &&
    lines[bottom + 1].trimEnd() !== border
  )
    bottom++;
  if (
    lines[top - 1]?.trimEnd() !== border ||
    lines[bottom + 1]?.trimEnd() !== border ||
    !lines[bottom + 2]?.startsWith(`${border}  `) ||
    !/ · \S/.test(lines[bottom + 2]) ||
    !lines[bottom + 3]?.startsWith(`${indent}╹▀▀▀`)
  )
    return unreadable();
  const content = lines
    .slice(top, bottom + 1)
    .map((row) => row.slice(indent.length + 3).trimEnd());
  const placeholder =
    top === bottom &&
    pane.cursorX === indent.length + 3 &&
    (!content[0] || placeholderShown(rows[top], rows[bottom + 2]));
  return { state: placeholder ? "empty" : "draft", rows: content };
}

/**
 * What the line below the prompt box names, `{ agent, model }`, or null without a prompt
 * box. Also read where the theme gives the box no edge. `agent` is null when a narrow
 * terminal leaves it out, and on the start screen: a prompt there opens a conversation
 * the server does not know yet. `title` is the open conversation's as the terminal's title
 * has it (`shownTitle`), or null.
 */
export function shownPrompt(raw, pane) {
  const lines = raw.split("\n").map(clean);
  const row = lines.findLastIndex((line) => /^ *┃/.test(line));
  const [, indent, label] = /^( *)┃ +(\S.*)$/.exec(lines[row] ?? "") ?? [];
  if (!label || lines[row - 1]?.slice(0, indent.length + 4).trim() !== "┃") return null;
  const home = /\+ New session\b/.test(lines[0]) || lines.some((line) => LOGO.test(line));
  // A wide terminal has a sidebar to the right.
  const [, agent, model] = /^(.+?) · (.+)$/.exec(label.split(/ {3,}/)[0].trim()) ?? [];
  return {
    agent: (!home && agent) || null,
    model: model ?? null,
    title: /^OC \| (.+)$/.exec(pane?.title ?? "")?.[1] ?? null,
  };
}

/**
 * `OPENCODE_CLI_CONFIG_CONTENT` with the terminal's title on, whatever the settings say:
 * turned off while OpenCode runs, the title would stay that of the conversation left
 * since. The user's own setting stays in `cli.json`, which this goes before. `content`
 * is what the variable held, comments allowed; what is no such object is left to OpenCode.
 */
export function titledConfig(content) {
  const errors = [];
  const config = content ? parse(content, errors, { allowTrailingComma: true }) : {};
  if (errors.length || !config || typeof config !== "object" || Array.isArray(config))
    return content;
  return JSON.stringify({ ...config, terminal: { ...config.terminal, title: true } });
}

/** How the terminal's title shortens a conversation's title. */
export const shownTitle = (title) =>
  title.length > 40 ? `${title.slice(0, 37)}…` : title;

/**
 * The slash commands (with aliases) the OpenCode 2.7.0 terminal UI runs itself: they
 * reach no session inbox, so only the screen confirms them.
 */
export const localCommands = (
  "agents btw cd clear compact connect copy debug diff editor exit export find fork " +
  "help highlights mcps models new open pair plugins redo reload rename restart " +
  "sessions settings skills stats status terminal themes timeline undo update usage " +
  "variants worktrees auth continue effort login project projects q quit resume side " +
  "thinking web"
).split(" ");

/** OpenCode recognizes a paste holding exactly one bare image path. */
export const images = { pathText: (file) => file };
