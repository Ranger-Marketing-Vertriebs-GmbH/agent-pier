import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { parseAnswer } from "../../server/features/assistants/runtimes/openclaw/dreams/openclaw-dream-answer.js";
import { markdownSegments } from "../../server/features/assistants/runtimes/openclaw/dreams/markdown-blocks.js";

// Lines of every kind a hand-written memory file holds, and what ends them.
const line = fc.oneof(
  fc.constantFrom(
    "",
    "   ",
    "\t",
    "# Facts",
    "## More ##",
    "Title",
    "===",
    "---",
    "***",
    "- item",
    "-",
    "  - nested",
    "    deeper",
    " * odd",
    "1. one",
    "12) twelve",
    "- [ ] task",
    "```js",
    "```",
    "  ```",
    "~~~~",
    "    code",
    "> quote",
    "| a | b |",
    "|---|---|",
    "<!-- mark -->",
    "<!-- open",
    "closed -->",
    "<details>",
    "</details>",
    "<pre>",
    "</pre>",
    "<b>lone</b>",
    "key: value",
    "...",
    "Plain text",
    "Ümläut 😀 text",
  ),
  fc.string(),
  fc.string({ unit: "binary" }),
);
const markdown = fc
  .tuple(
    fc.constantFrom("", "\uFEFF"),
    fc.array(fc.tuple(line, fc.constantFrom("\n", "\n", "\r\n", "\r")), {
      maxLength: 24,
    }),
    fc.oneof(fc.constant(""), line),
  )
  .map(([mark, lines, last]) => mark + lines.flat().join("") + last);
const blocksOf = (text) => markdownSegments(text).filter((s) => s.type === "block");
const headingsOf = (text) =>
  markdownSegments(text)
    .filter((s) => s.type === "heading")
    .map((s) => s.text.trimEnd());
const answer = (items) => JSON.stringify({ "MEMORY.md": items, summary: "" });
const open = (text) => new Set(blocksOf(text).map((b) => b.id));

test("any Markdown is cut into segments that are the file again", () => {
  fc.assert(
    fc.property(markdown, (text) => {
      const segments = markdownSegments(text);
      assert.equal(segments.map((s) => s.text).join(""), text);
      for (const s of segments) {
        assert.notEqual(s.text, "");
        if (s.type === "block") assert.equal(s.lead + s.body + s.end, s.text);
      }
    }),
    { numRuns: 2000 },
  );
});

test("an answer that changes nothing gives the file back byte for byte", () => {
  fc.assert(
    fc.property(markdown, (text) => {
      const kept = blocksOf(text).map(({ id }) => ({ keep: id }));
      for (const items of [[], kept])
        assert.equal(
          parseAnswer(answer(items), text, open(text)).files["MEMORY.md"],
          text,
        );
    }),
    { numRuns: 1000 },
  );
});

test("a change touches only what it names: the rest and every heading stay", () => {
  let applied = 0;
  fc.assert(
    fc.property(
      markdown,
      fc.array(fc.tuple(fc.nat(), fc.constantFrom("drop", "text", "add")), {
        maxLength: 4,
      }),
      (text, picks) => {
        const blocks = blocksOf(text);
        const heads = markdownSegments(text).filter((s) => s.type === "heading");
        const named = new Set();
        const items = [];
        for (const [n, kind] of picks) {
          if (kind === "add") {
            const under = heads.length ? heads[n % heads.length].id : undefined;
            items.push({ text: `- new fact ${items.length}`, ...(under && { under }) });
            continue;
          }
          if (!blocks.length) continue;
          const { id } = blocks[n % blocks.length];
          if (named.has(id)) continue;
          named.add(id);
          items.push(kind === "drop" ? { drop: id } : { text: "rewritten", from: [id] });
        }
        const parsed = parseAnswer(answer(items), text, open(text));
        // A file whose parts would run together is refused, never changed wrongly.
        if (!parsed) return;
        applied++;
        const next = parsed.files["MEMORY.md"];
        assert.deepEqual(headingsOf(next), headingsOf(text));
        const after = blocksOf(next).map((b) => b.lead + b.body);
        let at = 0;
        for (const b of blocks.filter(({ id }) => !named.has(id))) {
          const found = after.indexOf(b.lead + b.body, at);
          assert.ok(found >= at, JSON.stringify([text, next, b.body]));
          at = found + 1;
        }
      },
    ),
    { numRuns: 2000 },
  );
  assert.ok(applied > 1500, `only ${applied} of 2000 answers could be applied`);
});
