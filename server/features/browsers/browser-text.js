import { onDocument, onElement, refusal } from "./browser-page.js";

/*
 * `text`: what the current tab's page shows as text, or one element of it, without a
 * snapshot. It is the rendered text (innerText): nothing that is hidden with
 * `display: none` or `visibility: hidden`, and nothing of a frame, as in snapshots.
 * A text field named as the element answers its value; a password field answers
 * nothing, whatever it holds.
 *
 * Without `contains` it answers one part of at most `TEXT_LIMITS.bytes`, from
 * `offset` characters on: `{ text, total, shown, truncated, note? }` (counts in
 * characters). With `contains` it answers where that text occurs: `{ found, count,
 * matches }` with at most `TEXT_LIMITS.matches` snippets of about
 * `TEXT_LIMITS.snippet` characters; both sides are compared with runs of whitespace as
 * one space and without regard to case.
 *
 * The functions below run in the page. They are AgentPier's own and take their
 * arguments as values; no caller's code ever runs there.
 */
export const TEXT_LIMITS = Object.freeze({ bytes: 8000, matches: 5, snippet: 160 });

// The rendered text of `this`: a document, an element or a text node.
const RENDERED = `function () {
  const shown = (element) =>
    !!element &&
    (typeof element.checkVisibility !== "function" ||
      element.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true }));
  if (this.nodeType === 9) return this.body ? this.body.innerText : "";
  if (this.nodeType === 3) return shown(this.parentElement) ? this.data : "";
  if (this.nodeType !== 1 || !shown(this)) return "";
  if (this instanceof HTMLInputElement) {
    const typed = ["text", "search", "url", "tel", "email", "number"];
    return typed.includes(this.type) ? this.value : "";
  }
  if (this instanceof HTMLTextAreaElement) return this.value;
  return typeof this.innerText === "string" ? this.innerText : (this.textContent ?? "");
}`;
export const PART = `function (offset, max) {
  const text = String((${RENDERED}).call(this));
  return { total: text.length, part: text.slice(offset, offset + max) };
}`;
export const FIND = `function (wanted, most, around) {
  const flat = (value) => String(value).replace(/\\s+/g, " ").trim();
  const text = flat((${RENDERED}).call(this));
  const lower = text.toLowerCase();
  // Lowering may change a text's length; the snippets then come from the lowered one.
  const source = lower.length === text.length ? text : lower;
  const needle = flat(wanted).toLowerCase();
  const matches = [];
  let count = 0;
  if (!needle) return { count, matches };
  const pad = Math.max(20, Math.floor((around - needle.length) / 2));
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + needle.length)) {
    count++;
    if (matches.length >= most) continue;
    const from = Math.max(0, at - pad);
    const to = Math.min(source.length, at + needle.length + pad);
    matches.push((from > 0 ? "…" : "") + source.slice(from, to) + (to < source.length ? "…" : ""));
  }
  return { count, matches };
}`;

// `text` cut to at most `bytes`, between characters.
export function cutToBytes(text, bytes) {
  let part = text;
  for (let size = Buffer.byteLength(part); size > bytes; size = Buffer.byteLength(part))
    part = part.slice(
      0,
      Math.min(part.length - 1, Math.floor((part.length * bytes) / size)),
    );
  // Never half of a pair.
  const last = part.charCodeAt(part.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? part.slice(0, -1) : part;
}

// Runs `fn` on the element of number `input.element`, or on the current tab's document.
export async function onTarget(input, call, fn, args) {
  if (input.element !== undefined) {
    const { page, backendNodeId } = await call.element(input.element);
    return onElement(page, backendNodeId, fn, args, { heavy: true });
  }
  return onDocument(await call.page(await call.tab()), fn, args, { heavy: true });
}

export const textActions = Object.freeze({
  async text(input, call) {
    const limits = call.limits.text ?? TEXT_LIMITS;
    if (input.contains !== undefined) {
      if (input.offset !== undefined)
        throw refusal("BROWSER_INPUT_INVALID", {
          detail: "offset continues a text that was cut; it does not go with contains.",
        });
      if (!input.contains.trim())
        throw refusal("BROWSER_INPUT_INVALID", {
          detail: "contains needs more than spaces.",
        });
      const answer = await onTarget(input, call, FIND, [
        input.contains,
        limits.matches,
        limits.snippet,
      ]);
      const count = Number.isInteger(answer?.count) ? answer.count : 0;
      const matches = (Array.isArray(answer?.matches) ? answer.matches : [])
        .slice(0, limits.matches)
        .map((snippet) => String(snippet).slice(0, limits.snippet * 3));
      return { found: count > 0, count, matches };
    }
    const offset = input.offset ?? 0;
    const answer = await onTarget(input, call, PART, [offset, limits.bytes]);
    const total = Number.isInteger(answer?.total) ? answer.total : 0;
    const text = cutToBytes(String(answer?.part ?? ""), limits.bytes);
    const end = offset + text.length;
    const truncated = end < total;
    return {
      text,
      total,
      shown: text.length,
      truncated,
      ...(truncated && {
        note: `Showing characters ${offset + 1} to ${end} of ${total}. Call browser_text with offset ${end} for the next part.`,
      }),
    };
  },
});
