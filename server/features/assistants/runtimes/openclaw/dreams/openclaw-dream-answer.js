import { redactSecrets } from "../../../../../lib/secret-redaction.js";
import { clip, dreamSummaryLimit, unfenced } from "../../../dreams/dream-prompt.js";
import { itemOf, lineBreak, markdownSegments } from "./markdown-blocks.js";

/*
 * A dream's answer over an OpenClaw agent's MEMORY.md: what it drops, rewrites and adds,
 * by block id (markdown-blocks.js), applied to the file's own segments. Everything it
 * does not name stays where it stands, byte for byte, and so do headings, comments and
 * raw HTML. An answer that does not hold together changes nothing.
 */

const memoryFile = "MEMORY.md";

// "M3", "M3-M7" or "M1, M4-M6" as the ids it names, or null.
function idsOf(value, known) {
  const ids = [];
  for (const part of [value].flat()) {
    if (typeof part !== "string") return null;
    for (const piece of part.split(",")) {
      const range = /^\s*M(\d{1,6})(?:\s*-\s*M?(\d{1,6}))?\s*$/.exec(piece);
      if (!range) return null;
      const from = Number(range[1]);
      const to = Number(range[2] ?? range[1]);
      if (from < 1 || to < from || to > known) return null;
      for (let n = from; n <= to; n++) ids.push(`M${n}`);
    }
  }
  return ids;
}

// A new text with plain line breaks, without blank lines around it.
const tidy = (text) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();

// `text` as a list item behind `prefix`: its own marker goes, its further lines stand
// under its first one.
function asItem(text, prefix) {
  const own = itemOf(text.split("\n")[0]);
  const old = own?.content ?? 0;
  const indent = " ".repeat(itemOf(`${prefix}x`).content);
  return text
    .split("\n")
    .map((line, i) => {
      if (i === 0) return prefix + line.slice(own ? own.prefix.length : 0).trimStart();
      const lead = /^ */.exec(line)[0].length;
      const rest = line.slice(Math.min(lead, old));
      return rest.trim() ? indent + rest : "";
    })
    .join("\n");
}

// The marker of the item after one marked `item`: the next number of a numbered list.
function nextPrefix(item) {
  const mark = item.mark.replace(/^\d+/, (n) => String(Number(n) + 1));
  return `${" ".repeat(item.indent)}${mark} `;
}

// A rewritten block in the shape of the one it replaces, or null when it is no block.
function shaped(text, like) {
  let body = tidy(text);
  if (like)
    body = asItem(body, /[ \t]$/.test(like.prefix) ? like.prefix : `${like.prefix} `);
  const [block, ...more] = markdownSegments(body);
  if (more.length || block?.type !== "block" || block.lead || body.includes("\0"))
    return null;
  return body;
}

const isSecret = (text) => redactSecrets(text) !== text;

/**
 * The answer's items as what to do with `segments`, or null: `{ dropped, rewritten,
 * added, withheld }`. `dropped` is a set of ids, `rewritten` maps the first id an item
 * replaces to `{ body, from }`, `added` lists `{ text, under }`. Blocks outside `open`
 * (not shown to the model, or not in full) can only stay. An item whose text looks like
 * it holds a secret is withheld: what it would have replaced stays.
 */
function changes(items, segments, open) {
  const blocks = new Map(
    segments.filter((s) => s.type === "block").map((s) => [s.id, s]),
  );
  const headings = new Set(segments.filter((s) => s.type === "heading").map((s) => s.id));
  const kept = new Set();
  const used = new Set();
  const claim = (ids) =>
    ids.every((id) => {
      if (used.has(id) || kept.has(id) || !open.has(id)) return false;
      used.add(id);
      return true;
    });
  const found = { dropped: new Set(), rewritten: new Map(), added: [], withheld: 0 };
  for (const item of items) {
    if (!item || typeof item !== "object") return null;
    if ("keep" in item) {
      const ids = idsOf(item.keep, blocks.size);
      if (!ids || ids.some((id) => used.has(id))) return null;
      for (const id of ids) kept.add(id);
      continue;
    }
    if ("drop" in item) {
      const ids = idsOf(item.drop, blocks.size);
      if (!ids || !claim(ids)) return null;
      for (const id of ids) found.dropped.add(id);
      continue;
    }
    if (typeof item.text !== "string" || !item.text.trim()) return null;
    const from = idsOf(item.from ?? [], blocks.size);
    if (!from || !claim(from)) return null;
    const secret = isSecret(item.text);
    if (secret) found.withheld++;
    if (from.length) {
      const body = shaped(item.text, blocks.get(from[0]).item);
      if (body === null) return null;
      if (!secret) found.rewritten.set(from[0], { body, from });
      continue;
    }
    if (item.under !== undefined && !headings.has(item.under)) return null;
    if (shaped(item.text, null) === null) return null;
    if (!secret) found.added.push({ text: item.text, under: item.under ?? null });
  }
  return found;
}

const solid = (segment) => segment && segment.type !== "gap";

/** The segments after `change`, each with the heading it stands under. */
function applied(segments, change, eol) {
  const replaced = new Map();
  const gone = new Set(change.dropped);
  const blocks = new Map(
    segments.filter((s) => s.type === "block").map((s) => [s.id, s]),
  );
  for (const [first, { body, from }] of change.rewritten) {
    for (const id of from) if (id !== first) gone.add(id);
    // Every comment above a block that went in stays above the new one: OpenClaw's own
    // marks there say which chat an entry came from, and its forgetting goes by them.
    const lead = from
      .map((id) => blocks.get(id).lead)
      .map((text) => (text && !/[\r\n]$/.test(text) ? text + eol : text))
      .join("");
    replaced.set(first, { lead, body: body.replaceAll("\n", eol) });
  }
  const out = [];
  let under = null;
  let removed = false;
  for (const segment of segments) {
    if (segment.type === "heading") under = segment.id;
    if (gone.has(segment.id)) {
      removed = true;
      continue;
    }
    const before = out.at(-1);
    if (removed) {
      // One of the two gaps around what went goes too; without any, a blank line keeps
      // its neighbours from running together.
      if (segment.type === "gap" && !solid(before) && segment.text !== "\uFEFF") continue;
      if (solid(segment) && solid(before) && !(segment.item && before.item))
        out.push({ type: "gap", text: eol, under });
      removed = false;
    }
    const next = replaced.get(segment.id);
    out.push(
      next
        ? { ...segment, ...next, text: next.lead + next.body + segment.end, under }
        : { ...segment, under },
    );
  }
  for (const { text, under: id } of change.added) add(out, text, id, eol);
  return out;
}

// Puts a new block at the end of the section `id` heads, or of the last one; a list
// item behind the last item there, whatever follows the list.
function add(out, text, id, eol) {
  const [plain] = markdownSegments(tidy(text));
  const section = id ?? out.at(-1)?.under ?? null;
  const last = (fits) =>
    out.findLastIndex((segment) => segment.under === section && fits(segment));
  let at = plain.item ? last((segment) => segment.item) : -1;
  if (at < 0) at = last(({ type }) => type === "block" || type === "heading");
  // A file of nothing but gaps and fixed parts: at its end.
  if (at < 0) at = out.length - 1;
  const before = out[at];
  const list = before?.item;
  // A fact of one paragraph, or one more item, joins the list it is added to.
  const joins = list && (plain.item || !/^(?: {4}|\t| {0,3}(?:[`~]{3}|[>|]))/.test(text));
  const body = joins ? asItem(tidy(text), nextPrefix(list)) : tidy(text);
  const added = [];
  if (before && before.text !== "\uFEFF" && !/[\r\n]$/.test(before.text))
    added.push({ type: "gap", text: eol });
  if (solid(before) && !joins) added.push({ type: "gap", text: eol });
  const block = body.replaceAll("\n", eol);
  added.push({
    type: "block",
    text: block + eol,
    lead: "",
    body: block,
    end: eol,
    item: joins ? { ...itemOf(body) } : plain.item,
  });
  if (solid(out[at + 1])) added.push({ type: "gap", text: eol });
  out.splice(
    at + 1,
    0,
    ...added.map((segment) => ({ ...segment, under: before?.under ?? null })),
  );
}

// What must stand in the file whatever the gaps between: in this order, in these words.
const essence = (segments) =>
  segments
    .filter(solid)
    .map((s) => (s.type === "block" ? `${s.lead}${s.body}` : s.text.trimEnd()));

/**
 * The dream's answer over `content` as the new file, its counts and summary, or null
 * when it does not hold together: unknown or repeated ids, a text that is not exactly
 * one block, or a result that would not read back as its parts. `open` is the set of
 * ids the model may change (openclaw-dream-prompt.js). `dropped` and `blocks` are what
 * the guard counts.
 */
export function parseAnswer(text, content, open) {
  let answer;
  try {
    answer = JSON.parse(unfenced(text));
  } catch {
    return null;
  }
  const items = answer?.[memoryFile];
  if (!Array.isArray(items)) return null;
  const segments = markdownSegments(content);
  const change = changes(items, segments, open);
  if (!change) return null;
  const parts = applied(segments, change, lineBreak(content));
  const next = parts.map((segment) => segment.text).join("");
  const expected = essence(parts);
  const found = essence(markdownSegments(next));
  if (found.length !== expected.length || found.some((part, i) => part !== expected[i]))
    return null;
  const rewritten = [...change.rewritten.values()];
  const merged = rewritten.filter(({ from }) => from.length > 1);
  const blocks = segments.filter((s) => s.type === "block").length;
  const touched = rewritten.reduce((sum, { from }) => sum + from.length, 0);
  const summary = typeof answer.summary === "string" ? answer.summary.trim() : "";
  return {
    files: { [memoryFile]: next },
    counts: {
      [memoryFile]: {
        kept: blocks - touched - change.dropped.size,
        added: change.added.length,
        merged: merged.length,
        replaced: rewritten.length - merged.length,
        dropped: change.dropped.size,
        ...(change.withheld && { withheld: change.withheld }),
      },
    },
    summary: clip(redactSecrets(summary), dreamSummaryLimit),
    blocks,
    left: parts.filter((s) => s.type === "block").length,
  };
}
