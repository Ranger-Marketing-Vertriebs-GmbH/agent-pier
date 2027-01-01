// How AgentPier reads the Codex terminal: activity, composer, model picker and
// limit warnings. Pure screen parsing; the shared callers dispatch here.
import { currentCodexModel, codexModelFooter } from "../../models/codex-model-parser.js";
import { hookTrustScreen } from "../../requests/codex-hook-trust.js";
import { hookBrowserScreen } from "../../requests/codex-hook-browser.js";
import { modelQuestionScreen } from "../../requests/codex-model-question.js";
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

// Codex colors its prompt by reasoning level: a purple » while Ultra is on for the
// conversation (0.173; the transcript keeps ›) and an orange › on Max, in truecolor
// or, in a 256-color tmux, as a palette color. The readers below take it for the bold
// ›; only the styled glyph counts, never a » typed or quoted in a row.
const styledPrompt =
  /^\x1b\[1m\x1b\[38;(?:2;\d{1,3};\d{1,3};\d{1,3}|5;\d{1,3})m[›»]\x1b\[0m /;
const promptGlyph = (raw) =>
  raw.replace(new RegExp(styledPrompt.source, "gm"), "\x1b[1m›\x1b[0m ");

// Codex sets its composer apart in one of two ways. With a known terminal background
// it fills the composer's rows with a background color. While it cannot tell the
// background, as in a tmux pane no client has attached to yet, Codex 0.174 draws a
// gray rule above and below instead; tmux carries the rule's color into the next row,
// which then resets it (`\x1b[1m\x1b[39m›`). The readers below know the composer
// without either, so backgrounds are dropped and the two rules around the live
// prompt, never a rule in the transcript, read as its blank padding rows. On some
// terminals (seen with 0.180.0) the fill sets a text color too, right before its
// background (`\x1b[38;2;133;133;133m\x1b[48;2;30;30;30m`); that color goes with it.
const fillText = /\x1b\[38;(?:2;\d+;\d+;\d+|5;\d+)m(?=\x1b\[48;)/g;
const background = (codes) => {
  const kept = [];
  for (let i = 0; i < codes.length; i++) {
    if (codes[i] === "48") i += codes[i + 1] === "2" ? 4 : codes[i + 1] === "5" ? 2 : 0;
    else if (codes[i] !== "49") kept.push(codes[i]);
  }
  return kept;
};
const unfilled = (row) =>
  /\x1b\[(?:[\d;]*;)?4[89][;m]/.test(row)
    ? row.replace(fillText, "").replace(/\x1b\[([\d;]+)m/g, (sequence, codes) => {
        const kept = background(codes.split(";"));
        return kept.length ? `\x1b[${kept.join(";")}m` : "";
      })
    : row;
const rule = /^(?:\x1b\[[\d;]*m)*─{4,}(?:\x1b\[[\d;]*m)*$/;
const borderedPrompt =
  /^\x1b\[1m\x1b\[39m›\x1b\[0m |^\x1b\[1m\x1b\[38;[\d;]+m[›»]\x1b\[0m /;
const carried = (row = "") => row.replace(/^((?:\x1b\[1m)?)\x1b\[39m/, "$1");
/** The styled `rows` with the composer's fill and rules read as the plain composer. */
function plainComposer(screen) {
  const rows = screen.map(unfilled);
  const result = [...rows];
  for (let top = 0; top < rows.length - 2; top++) {
    if (!rule.test(rows[top]) || !borderedPrompt.test(rows[top + 1])) continue;
    const bottom = rows.findIndex((row, i) => i > top + 1 && rule.test(row));
    if (bottom < 0) continue;
    result[top] = result[bottom] = "";
    result[top + 1] = carried(rows[top + 1]);
    if (bottom + 1 < rows.length) result[bottom + 1] = carried(rows[bottom + 1]);
  }
  return result;
}
/** A raw screen as the readers below expect it: no composer rules, a bold ›. */
const screenOf = (raw) => promptGlyph(plainComposer(raw.split("\n")).join("\n"));

// The headings of Codex's list of held messages (0.180.0). Only the first was seen on
// screen (tests/fixtures/tui-input/codex-0180-queued.json); the other two are the
// headings its binary names for the same list.
const heldHeader =
  /^• (?:Messages to be submitted (?:after next tool call|at end of turn)|Queued follow-up inputs)/;

/** `{ lines, original }`: the last screen rows, plain and styled. */
export function activity({ lines: rows, original: screen }) {
  const original = plainComposer(screen);
  // The colored prompt reads as › in a filled composer too (0.180.0 at Ultra).
  const lines = rows.map((line, i) => {
    const row = original[i] === screen[i] ? line : clean(original[i]);
    return styledPrompt.test(original[i] || "") ? `›${row.slice(1)}` : row;
  });
  const prompt = nativePromptRow(lines, { near: 10 });
  if (prompt < 0) return { state: "unknown" };
  let index = prompt - 1;
  // Codex lists the messages it holds for later between its status row and the
  // composer; the status row is the one above that list.
  for (;;) {
    while (index >= 0 && !lines[index].trim()) index--;
    let header = -1;
    for (let i = index; i >= 0 && lines[i].trim(); i--)
      if (heldHeader.test(lines[i]) && original[i].startsWith("\x1b[2m• ")) header = i;
    if (header < 0) break;
    index = header - 1;
  }
  const status = lines[index]?.trim() || "";
  const styled = /\x1b\[(?:\d+;)*2(?:;\d+)*m/.test(original[index] || "");
  if (
    /^(?:[•●◦◉◌⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+[^\n]{1,140}|(?:Working|Thinking|Running|Reconnecting|Waiting for background terminal)[^\n]{0,100})\(\d+(?:h\s+\d+m\s+\d+s|m\s+\d+s|s)\s+[•·]\s+esc to interrupt\)/.test(
      status,
    ) &&
    styled
  )
    return { state: "working", evidence: status };
  if (/esc to interrupt/.test(status)) return { state: "unknown" };
  return { state: "idle" };
}

/** `{ lines, row, pane }`: the styled screen rows and the cursor row among them. */
export function composer({ lines: rows, row, pane }) {
  const lines = plainComposer(rows);
  const line = promptGlyph(lines[row]);
  const text = clean(line);
  if (
    !line.startsWith("\x1b[1m›\x1b[0m ") ||
    clean(lines[row + 1] || "").trim() ||
    !/^  .+ · .+/.test(clean(lines[row + 2] || ""))
  )
    return unknownComposer();
  if (/^\x1b\[1m›\x1b\[0m \x1b\[2m[^\x1b]+\x1b\[0m$/.test(line))
    return pane.cursorX === 2 ? { state: "empty", text: "" } : unknownComposer();
  const draft = text.slice(2);
  if (
    !draft ||
    /\[Pasted|[\x00-\x1f\x7f-\x9f]/.test(draft) ||
    text.length >= pane.width - 1 ||
    pane.cursorX !== text.length
  )
    return unknownComposer();
  return { state: "text", text: draft };
}

function parsePicker(raw) {
  const lines = styledLines(raw);
  // "More reasoning…" in the reasoning list opens a list of its own, "Advanced
  // Reasoning" (Max, Ultra), with the same footer.
  const found = pickerTitle(lines, (title) =>
    /^(?:Select (?:Model(?: and Effort)?|Reasoning Level for .+)|Advanced Reasoning)$/.test(
      title,
    ),
  );
  if (!found) return null;
  const { start, kind } = found;
  // The native dialog footer must be the last content on screen. A model menu
  // quoted in an assistant response still has the real composer below it.
  if (!pickerFooter(lines, start)) return null;
  const { options, selected, current, numbers } = numberedOptions(lines, start, kind, {
    numbersEnd: true,
  });
  // Codex shows eight rows of a longer list (nine models with a ChatGPT login in
  // 0.180.0), with an ↑ or ↓ row where it hides some. Its row numbers count the whole
  // list, so there they are the options' ids and `window` says where rows are hidden.
  // Only the rows 1 to 9 show a number; `last` marks a part that must not move down,
  // as the ninth is its first row and no other tells where the part lies.
  const marked = (glyph) => lines.slice(start + 1).some((line) => line.text === glyph);
  const window = { above: marked("↑"), below: marked("↓") };
  if (numbers[0] === 9) window.last = true;
  const scrolls = window.above || window.below;
  const id = (index) => String(numbers[index] - 1);
  const menu = pickerMenu(raw, {
    title: lines[start].text.trim(),
    kind,
    options: scrolls ? options.map((option, i) => ({ ...option, id: id(i) })) : options,
    selected: scrolls && selected !== null ? id(Number(selected)) : selected,
    current,
  });
  if (menu && scrolls) menu.window = window;
  return menu;
}

function promptReady(screen) {
  const raw = screenOf(screen);
  const text = plain(raw);
  const lines = styledLines(raw);
  const { index, footerText } = promptRow(lines);
  const codexFooter = codexModelFooter(text);
  const hasFooter = !!codexFooter || promptFooterHints.test(footerText);
  if (index < 0 || index < lines.length - 10 || !hasFooter) return false;
  // Codex keeps prior command output above the composer. Only its current
  // status row and composer/footer can block opening the native picker.
  // /model is available during Codex tasks; an interrupt hint is not a blocker.
  let status = index - 1;
  while (status >= 0 && !lines[status].text.trim()) status--;
  const current = [
    lines[status]?.text || "",
    ...lines.slice(index).map((line) => line.text),
  ].join("\n");
  if (promptBlocking.test(current)) return false;
  const prompt = lines[index];
  const offset = prompt.text.indexOf("›") + 1;
  // A newline at the start of a draft leaves the prompt row empty. Preserve
  // every continuation row up to the native footer before typing /model.
  const footer =
    codexFooter?.index > index
      ? codexFooter.index
      : lines.findLastIndex(
          (line, position) => position > index && promptFooterHints.test(line.text),
        );
  const chars = [
    ...prompt.cells.slice(offset),
    ...lines.slice(index + 1, footer).flatMap((line) => line.cells),
  ].filter((x) => x.ch.trim());
  return chars.length === 0 || chars.every((x) => x.dim);
}

const spaced = (label) => label.replaceAll("-", " ");
/**
 * The model behind the name the picker displays, for a reload: a listed label or id
 * (`models` from history.models), else "<name> <effort>" with a reasoning effort.
 * Codex 0.180.0 writes a name in its picker and footer with spaces where the
 * app-server's `displayName` has hyphens ("GPT-6.3 Astra" for "GPT-6.3-Astra", "GPT-6
 * Astra" for "GPT-6-Astra"), so labels compare with hyphens read as spaces.
 * Without a list only an exact id that `observed` or `fallback` confirms counts.
 */
function resolveDisplayed(
  displayedModel,
  { observed, fallback: fallbackModel, models: codexModels, identifier, unavailable },
) {
  const lookup = (name) => {
    const matches = new Set(
      (codexModels || [])
        .filter((model) => spaced(model.label) === spaced(name) || model.modelId === name)
        .map((model) => identifier(model.modelId))
        .filter(Boolean),
    );
    if (matches.size > 1) throw unavailable();
    if (matches.size) return [...matches][0];
    const exact = identifier(name);
    if (exact && (!codexModels || exact === observed || exact === fallbackModel))
      return exact;
    return undefined;
  };
  const exact = lookup(displayedModel);
  if (exact) return { modelId: exact };
  const codex =
    /^(.*?) (none|minimal|low|medium|high|xhigh|persistent|max|ultra)(?: effort)?$/.exec(
      displayedModel,
    );
  const modelId = codex && lookup(codex[1]);
  if (modelId) return { modelId, reasoningEffort: codex[2] };
  return undefined;
}

export const modelPicker = {
  // Codex coalesces rapid keystrokes as a paste burst, including a following Enter.
  openKeys: [{ type: "/model" }, { pauseMs: 250 }, { keys: ["Enter"] }],
  parse: parsePicker,
  // A picker's own rows are no composer: "› 1. Low" above "enter default · …".
  current: (raw) => (parsePicker(raw) ? null : currentCodexModel(plain(screenOf(raw)))),
  promptReady,
  unsupported: () => false,
  resolveDisplayed,
};

// Native Codex warning cell (0.157.x). Require its bold/color styling and glyph,
// never search ordinary transcript prose or a typed prompt for keywords.
const codexHead = /^(?:\x1b\[[0-9;]*m)*\x1b\[(?:1|33|93|38;5;3|38;5;11)m⚠ /;
const codexWarning =
  /^⚠ (Heads up, you have less than (?:[1-9]|[1-9][0-9])% of your [a-zA-Z0-9 ()-]{1,60} limit left\. Run \/status for a breakdown\.)$/;

/** `{ styled, lines }`: the visible rows, styled and plain. */
export function limitWarning({ styled, lines }) {
  const warnings = new Set();
  for (let row = 0; row < lines.length; row++) {
    if (!codexHead.test(styled[row])) continue;
    let value = "";
    for (let end = row; end < Math.min(row + 6, lines.length); end++) {
      if (!lines[end].trim()) break;
      value += (value ? " " : "") + lines[end].trim();
      const match = codexWarning.exec(value);
      if (match) {
        warnings.add(match[1]);
        break;
      }
      if (value.length > 240) break;
    }
  }
  return warnings;
}

/**
 * `{ styled, lines, row, pane, hashes }`: the hashes of the inputs Codex queued
 * after the next tool call; incomplete, wrapped or restyled rows read as none.
 */
export function queuedInputs({ styled: rows, row, pane, hashes }) {
  const styled = plainComposer(rows);
  const lines = styled.map(clean);
  const values = [];
  let end = row - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  let start = end;
  while (start >= 0 && /^  ↳ .+/.test(lines[start])) start--;
  let header = start;
  while (header >= Math.max(0, start - 3) && !styled[header].startsWith("\x1b[2m• "))
    header--;
  if (
    header < 0 ||
    !/^• Messages to be submitted after next tool call \(press esc to interrupt and send immediately\)$/.test(
      lines
        .slice(header, start + 1)
        .map((line) => line.trim())
        .join(" "),
    ) ||
    !styled[header]?.startsWith("\x1b[2m• ")
  )
    return [];
  for (let i = start + 1; i <= end; i++) {
    if (!/^\x1b\[2m  ↳ [^\x1b]+\x1b\[0m$/.test(styled[i])) return [];
    values.push(lines[i].slice(4));
  }
  return hashes(values, pane);
}

/** Whether the screen lists inputs the user queued with Tab for after the turn. */
export const hasFollowUps = (raw) =>
  raw.split("\n").some((row) => /^• Queued follow-up inputs/.test(clean(row)));

/**
 * `{ raw, pane }`: the native prompt box Codex draws (`empty` or `draft` with its
 * `rows`), `dialog` for a native selector, or undefined when neither shows.
 */
export function promptState({ raw: screen, pane }) {
  const raw = screenOf(screen);
  const rows = raw.split("\n").slice(0, pane.height);
  const lines = rows.map(clean);
  const cursor = pane.cursorY;
  const start = rows.findLastIndex(
    (row, i) => i <= cursor && /^\x1b\[1m›\x1b\[0m /.test(row),
  );
  if (start >= 0) {
    const footer = lines.findLastIndex(
      (row, i) => i > start && /^  .+ · .+/.test(row) && !lines[i - 1]?.trim(),
    );
    const end = footer - 2;
    if (
      cursor >= start &&
      cursor <= end &&
      lines
        .slice(start + 1, end + 1)
        .every((row) => !row.trim() || row.startsWith("  ")) &&
      !lines[end + 1]?.trim() &&
      /^  .+ · .+/.test(lines[end + 2] || "")
    ) {
      const content = lines.slice(start, end + 1).map((row) => row.slice(2));
      const placeholder =
        start === end &&
        pane.cursorX === 2 &&
        /^\x1b\[1m›\x1b\[0m \x1b\[2m[^\x1b]+\x1b\[0m$/.test(rows[start]);
      return { state: placeholder ? "empty" : "draft", rows: content };
    }
  }
  // The hooks browser takes keys of its own (`t` trusts all hooks, space toggles one).
  if (hookBrowserScreen(raw)) return { state: "dialog" };
  // Native selectors end with this footer; a normal composer above wins.
  const bottom = lines
    .filter((row) => row.trim())
    .slice(-4)
    .join("\n");
  if (
    /\b(?:enter|esc)\b.*(?:select|confirm|continue|cancel|back|quit|deny|reject)/i.test(
      bottom,
    )
  )
    return { state: "dialog" };
  return undefined;
}

/** Codex wraps a pasted line without a newline: the rows joined end with the text. */
export const promptProof = (rows, text) =>
  rows.join("").endsWith(text.replaceAll("\n", ""));

/** Local commands that send no submit event; delivery confirms them by screen. */
export const localCommands = ["status", "compact", "model", "diff", "mention"];

/**
 * The startup hook review, the hooks browser while it shows hooks to review and the
 * question about an older model hold input until the owner answers them
 * (codex-hook-browser.js, codex-model-question.js).
 */
export function blockingScreen(raw) {
  const browser = hookBrowserScreen(raw);
  return (
    hookTrustScreen(raw) || (browser?.count ? browser : null) || modelQuestionScreen(raw)
  );
}

/**
 * Codex tokenizes bare paths on spaces; a quoted path remains one image. Codex
 * 0.164 refuses a message whose images exceed 32 MiB once base64-encoded and puts
 * it back into its own prompt (`MAX_IMAGE_BYTES`, tui image_submission.rs).
 */
export const images = {
  pathText: (file) => JSON.stringify(file),
  maxEncodedBytes: 32 * 1024 * 1024,
};
