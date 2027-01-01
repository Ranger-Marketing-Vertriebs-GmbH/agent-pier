/*
 * An OpenClaw agent's MEMORY.md as the nightly dream handles it: free Markdown, cut into
 * segments whose texts joined are the file, character for character, whatever it holds
 * (a byte order mark, CRLF, an open fence, no final newline). Blocks follow CommonMark
 * where it decides what belongs together; what the cut gets wrong can only make a block
 * larger or smaller, never lose a character.
 *
 * Segment types:
 * - gap: blank lines (and a byte order mark);
 * - heading: an ATX or setext heading, `id` H1, H2, …;
 * - fixed: what a dream never touches: front matter, a thematic break, raw HTML, a
 *   comment that stands alone;
 * - block: one top-level list item with everything nested in it, one paragraph, quote,
 *   table or fenced or indented code, `id` M1, M2, … `lead` is the comment lines directly
 *   above it (OpenClaw marks where an entry came from there), `body` the block itself
 *   and `end` its line break, if any. `item` describes a list item's marker.
 */

const lineOf = /[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g;
const breakOf = /(?:\r\n|\r|\n)$/;
const bom = "\uFEFF";

const itemMark = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const underline = /^ {0,3}(?:=+|-+)[ \t]*$/;
const rule = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const quote = /^ {0,3}>/;
const comment = /^ {0,3}<!--/;
const verbatim = /^ {0,3}<(pre|script|style|textarea)(?:[\s>]|$)/i;
const html =
  /^ {0,3}(?:<\/?(?:address|article|aside|blockquote|body|center|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|nav|ol|optgroup|option|p|pre|script|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|ul)(?:[\s/>]|$)|<[!?])/i;
// A line that is one whole tag of any other name, alone.
const loneTag = /^ {0,3}<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>[ \t]*$/i;

const blank = (line) => /^[ \t]*$/.test(line);

// The columns of a line's leading white space, a tab running to the next fourth.
function indentOf(line, from = 0) {
  let column = from;
  for (const c of line) {
    if (c === " ") column++;
    else if (c === "\t") column += 4 - (column % 4);
    else break;
  }
  return column;
}

/** The marker of a list item's first line, or null: `{ prefix, indent, mark, content }`. */
export function itemOf(line) {
  const found = itemMark.exec(line);
  if (!found || rule.test(line)) return null;
  const [prefix, indent, mark, space] = found;
  const marked = indent.length + mark.length;
  const width = indentOf(space, marked) - marked;
  // Five columns or more are one space and indented code; none is an empty item.
  const padding = width >= 1 && width <= 4 ? width : 1;
  return { prefix, indent: indent.length, mark, content: marked + padding };
}

function fenceOf(line) {
  const found = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!found || (found[1][0] === "`" && found[2].includes("`"))) return null;
  return found[1];
}
const closes = (line, fence) => {
  const found = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line);
  return !!found && found[1][0] === fence[0] && found[1].length >= fence.length;
};

const startsHtml = (line) => html.test(line) || comment.test(line);
// What ends a paragraph without a blank line before it; of the numbered items only "1."
// does, and an empty item never.
const interrupts = (line) => {
  const item = itemOf(line);
  return (
    heading.test(line) ||
    rule.test(line) ||
    !!fenceOf(line) ||
    startsHtml(line) ||
    (!!item && line.length > item.prefix.length && /^(?:\D|1[.)]$)/.test(item.mark))
  );
};

// Each reader takes the lines (without their breaks) and the first line of the segment,
// and answers the line after its last one.

function frontMatter(lines) {
  if (lines[0] !== "---" || !/^[\w"'-][^:]*:/.test(lines[1] ?? "")) return 0;
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
  return end + 1;
}

function fencedEnd(lines, at, fence) {
  let end = at + 1;
  while (end < lines.length && !closes(lines[end], fence)) end++;
  return Math.min(end + 1, lines.length);
}

function commentEnd(lines, at) {
  let end = at;
  while (end < lines.length && !lines[end].includes("-->")) end++;
  return Math.min(end + 1, lines.length);
}

function htmlEnd(lines, at) {
  const open = verbatim.exec(lines[at]);
  let end = at;
  if (open) {
    const close = `</${open[1].toLowerCase()}>`;
    while (end < lines.length && !lines[end].toLowerCase().includes(close)) end++;
    return Math.min(end + 1, lines.length);
  }
  while (end < lines.length && !blank(lines[end])) end++;
  return end;
}

// The next line that is not blank, or the end.
function pastBlanks(lines, at) {
  let next = at;
  while (next < lines.length && blank(lines[next])) next++;
  return next;
}

function codeEnd(lines, at) {
  let end = at + 1;
  for (;;) {
    const next = pastBlanks(lines, end);
    if (next >= lines.length || indentOf(lines[next]) < 4) return end;
    end = next + 1;
  }
}

function itemEnd(lines, at, item) {
  let end = at + 1;
  let fence = null;
  const follow = (line) => {
    if (fence) {
      if (closes(line, fence)) fence = null;
      return;
    }
    fence = fenceOf(line.replace(/^(?:[ \t]*(?:[-*+]|\d{1,9}[.)])(?=[ \t]))*[ \t]*/, ""));
  };
  follow(lines[at]);
  for (;;) {
    const next = pastBlanks(lines, end);
    if (next >= lines.length) return end;
    const line = lines[next];
    if (indentOf(line) < item.content) {
      // Only a paragraph's text may go on further left, on the very next line.
      const lazy =
        next === end && !fence && !itemOf(line) && !quote.test(line) && !interrupts(line);
      if (!lazy) return end;
    }
    follow(line);
    end = next + 1;
  }
}

// A paragraph, quote or table; `title` when an underline makes it a heading.
function textEnd(lines, at) {
  const quoted = quote.test(lines[at]);
  let end = at + 1;
  while (end < lines.length && !blank(lines[end])) {
    if (!quoted && underline.test(lines[end])) return { end: end + 1, title: true };
    if (interrupts(lines[end]) || (!quoted && quote.test(lines[end]))) break;
    end++;
  }
  return { end, title: false };
}

function unitAt(lines, at) {
  const line = lines[at];
  if (heading.test(line)) return { type: "heading", end: at + 1 };
  const fence = fenceOf(line);
  if (fence) return { type: "block", end: fencedEnd(lines, at, fence) };
  if (rule.test(line)) return { type: "fixed", end: at + 1 };
  if (startsHtml(line) || loneTag.test(line)) {
    if (!comment.test(line)) return { type: "fixed", end: htmlEnd(lines, at) };
    const end = commentEnd(lines, at);
    // A comment leads the block below it only when nothing else stands on its lines.
    const pure = lines[end - 1].trimEnd().endsWith("-->");
    return { type: "fixed", comment: pure, end };
  }
  if (indentOf(line) >= 4) return { type: "block", end: codeEnd(lines, at) };
  const item = itemOf(line);
  if (item) return { type: "block", item, end: itemEnd(lines, at, item) };
  const { end, title } = textEnd(lines, at);
  return { type: title ? "heading" : "block", end };
}

/** The segments of `content` (see above); their `text`s joined are `content`. */
export function markdownSegments(content) {
  const segments = [];
  const start = content.startsWith(bom) ? bom.length : 0;
  if (start) segments.push({ type: "gap", text: bom });
  const raw = content.slice(start).match(lineOf) ?? [];
  const lines = raw.map((line) => line.replace(breakOf, ""));
  const text = (from, to) => raw.slice(from, to).join("");
  let blocks = 0;
  let headings = 0;
  let at = frontMatter(lines);
  if (at) segments.push({ type: "fixed", text: text(0, at) });
  // The start of the comment lines directly above the current line, if any.
  let lead = null;
  while (at < lines.length) {
    const gap = pastBlanks(lines, at);
    const unit = gap > at ? { type: "gap", end: gap } : unitAt(lines, at);
    if (unit.comment) {
      lead ??= at;
      at = unit.end;
      continue;
    }
    if (lead !== null && unit.type !== "block")
      segments.push({ type: "fixed", text: text(lead, at) });
    if (unit.type === "block") {
      const own = text(at, unit.end);
      const end = breakOf.exec(own)?.[0] ?? "";
      segments.push({
        type: "block",
        id: `M${++blocks}`,
        text: text(lead ?? at, unit.end),
        lead: lead === null ? "" : text(lead, at),
        body: end ? own.slice(0, -end.length) : own,
        end,
        item: unit.item ?? null,
      });
    } else
      segments.push({
        type: unit.type,
        text: text(at, unit.end),
        ...(unit.type === "heading" && { id: `H${++headings}` }),
      });
    lead = null;
    at = unit.end;
  }
  if (lead !== null) segments.push({ type: "fixed", text: text(lead, at) });
  return segments;
}

/** The line break the file uses: its first one, else a plain one. */
export const lineBreak = (content) => /\r\n|\r|\n/.exec(content)?.[0] ?? "\n";
