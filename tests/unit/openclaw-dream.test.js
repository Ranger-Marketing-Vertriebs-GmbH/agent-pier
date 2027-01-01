import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { dreamOnce } from "../../server/features/assistants/dreams/dream-once.js";
import { markdownSegments } from "../../server/features/assistants/runtimes/openclaw/dreams/markdown-blocks.js";
import { parseAnswer } from "../../server/features/assistants/runtimes/openclaw/dreams/openclaw-dream-answer.js";
import { openClawDreamFormat } from "../../server/features/assistants/runtimes/openclaw/dreams/openclaw-dream-format.js";
import {
  dropLimit,
  injectedLimit,
  leastSize,
  memoryGuard,
} from "../../server/features/assistants/runtimes/openclaw/dreams/openclaw-dream-guard.js";
import {
  dreamRoom,
  openClawDreamInput,
  openClawDreamInstructions,
} from "../../server/features/assistants/runtimes/openclaw/dreams/openclaw-dream-prompt.js";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const blocks = (text) => markdownSegments(text).filter((s) => s.type === "block");
const bodies = (text) => blocks(text).map((b) => b.body);
const types = (text) => markdownSegments(text).map((s) => s.type);
const all = (text) => new Set(blocks(text).map((b) => b.id));
const parse = (text, items, open = all(text)) =>
  parseAnswer(JSON.stringify({ "MEMORY.md": items, summary: "Done." }), text, open);
const next = (text, items, open) => parse(text, items, open)?.files["MEMORY.md"] ?? null;

const memory = [
  "# About",
  "",
  "Ada runs the lab.",
  "",
  "## Likes",
  "",
  "- Tea",
  "- Green tea",
  "  - from Uji",
  "- Cats",
  "",
  "## Setup",
  "",
  "```sh",
  "# not a heading",
  "- not an item",
  "",
  "make",
  "```",
  "",
  "| Host | Use |",
  "| --- | --- |",
  "| ada | build |",
  "",
].join("\n");

test("blocks are list items with what is nested, paragraphs, code and tables", () => {
  assert.deepEqual(bodies(memory), [
    "Ada runs the lab.",
    "- Tea",
    "- Green tea\n  - from Uji",
    "- Cats",
    "```sh\n# not a heading\n- not an item\n\nmake\n```",
    "| Host | Use |\n| --- | --- |\n| ada | build |",
  ]);
  assert.deepEqual(
    markdownSegments(memory)
      .filter((s) => s.type === "heading")
      .map((s) => [s.id, s.text]),
    [
      ["H1", "# About\n"],
      ["H2", "## Likes\n"],
      ["H3", "## Setup\n"],
    ],
  );
});

test("an item keeps its paragraphs and its indented code; a fence of its own stands alone", () => {
  assert.deepEqual(
    bodies("- a\n\n  more\n\n  ```\n  x\n\n  y\n  ```\n- b\n```\nz\n```\n"),
    ["- a\n\n  more\n\n  ```\n  x\n\n  y\n  ```", "- b", "```\nz\n```"],
  );
  // Text on the very next line goes on with the item; a new list does not.
  assert.deepEqual(bodies("1. a\nlazy\n2. b\n* c"), ["1. a\nlazy", "2. b", "* c"]);
});

test("front matter, rules, raw HTML and lone comments are fixed", () => {
  const text =
    "---\nname: x\n---\n<!-- owner's note -->\n\nFact\n\n---\n\n<details>\nold\n</details>\n\nTitle\n---\n";
  assert.deepEqual(
    types(text).filter((t) => t !== "gap"),
    ["fixed", "fixed", "block", "fixed", "fixed", "heading"],
  );
  assert.deepEqual(bodies(text), ["Fact"]);
});

test("comment lines directly above a block belong to it", () => {
  const text = "- a\n<!-- openclaw-memory-lineage:1 -->\n- b\n\n<!-- alone -->\n\n- c\n";
  assert.deepEqual(
    blocks(text).map((b) => [b.lead, b.body]),
    [
      ["", "- a"],
      ["<!-- openclaw-memory-lineage:1 -->\n", "- b"],
      ["", "- c"],
    ],
  );
});

test("an answer merges, rewrites, adds and drops in place", () => {
  assert.equal(
    next(memory, [
      { keep: "M1" },
      { text: "Green tea from Uji", from: ["M2", "M3"] },
      { text: "- Dogs", under: "H2" },
      { text: "Ada runs the Berlin lab.", from: ["M1"] },
      { drop: "M4" },
    ]),
    // M1 is both kept and replaced: refused.
    null,
  );
  const parsed = parse(memory, [
    { text: "Green tea from Uji", from: ["M2", "M3"] },
    { text: "Dogs", under: "H2" },
    { text: "Ada runs the Berlin lab.", from: ["M1"] },
    { drop: "M4" },
    { keep: "M5-M6" },
  ]);
  assert.equal(
    parsed.files["MEMORY.md"],
    memory
      .replace("Ada runs the lab.", "Ada runs the Berlin lab.")
      .replace(
        "- Tea\n- Green tea\n  - from Uji\n- Cats\n",
        "- Green tea from Uji\n- Dogs\n",
      ),
  );
  assert.deepEqual(parsed.counts["MEMORY.md"], {
    kept: 2,
    added: 1,
    merged: 1,
    replaced: 1,
    dropped: 1,
  });
  assert.equal(parsed.summary, "Done.");
});

test("blocks the answer does not name stay where they are", () => {
  assert.equal(next(memory, []), memory);
  assert.equal(next(memory, [{ keep: "M2" }]), memory);
});

test("an answer that does not hold together gives nothing", () => {
  const bad = [
    [{ keep: "M7" }],
    [{ keep: "H1" }],
    [{ drop: "M0" }],
    [{ drop: "M3-M2" }],
    [{ drop: "M2" }, { drop: "M2" }],
    [{ text: "x", from: ["M2"] }, { drop: "M2" }],
    [{ text: "x", from: ["M2"] }, { keep: "M1-M3" }],
    [{ text: "x", under: "H9" }],
    [{ text: "   ", from: ["M2"] }],
    [{ text: "# New heading" }],
    [{ text: "- one\n- two" }],
    [{ text: "one\n\ntwo", under: "H1" }],
    [{ text: "a\0b" }],
    [{ nothing: 1 }],
    [null],
    "M1",
  ];
  for (const items of bad)
    assert.equal(parse(memory, items), null, JSON.stringify(items));
  assert.equal(parseAnswer("no JSON", memory, all(memory)), null);
  assert.equal(parseAnswer("[]", memory, all(memory)), null);
  // A fenced answer is read all the same.
  assert.equal(
    parseAnswer('```json\n{"MEMORY.md": []}\n```', memory, all(memory)).files[
      "MEMORY.md"
    ],
    memory,
  );
});

test("the file's line breaks, mark and missing last line break stay", () => {
  const text = "\uFEFF# A\r\n\r\n- one\r\n- two";
  assert.equal(
    next(text, [{ text: "- three\n  - nested", under: "H1" }]),
    "\uFEFF# A\r\n\r\n- one\r\n- two\r\n- three\r\n  - nested\r\n",
  );
  assert.equal(next(text, [{ drop: "M1" }]), "\uFEFF# A\r\n\r\n- two");
  assert.equal(
    next(text, [{ text: "zwei", from: ["M2"] }]),
    "\uFEFF# A\r\n\r\n- one\r\n- zwei",
  );
});

test("a new fact takes the form of the list it joins, or stands as written", () => {
  assert.equal(next("1. a\n2. b\n", [{ text: "c" }]), "1. a\n2. b\n3. c\n");
  assert.equal(next("* a\n", [{ text: "- b" }]), "* a\n* b\n");
  assert.equal(next("", [{ text: "- a" }, { text: "b" }]), "- a\n- b\n");
  assert.equal(next("# A\n# B\n", [{ text: "x", under: "H1" }]), "# A\n\nx\n\n# B\n");
  assert.equal(next("Text", [{ text: "More" }]), "Text\n\nMore\n");
  // Behind the section's list, not behind what follows it; without a heading, in the
  // last section.
  const two = "# A\n- a\n\nText\n# B\n\nEnd\n";
  assert.equal(
    next(two, [{ text: "- b", under: "H1" }]),
    "# A\n- a\n- b\n\nText\n# B\n\nEnd\n",
  );
  assert.equal(next(two, [{ text: "- b" }]), `${two}\n- b\n`);
});

test("what goes leaves no neighbours running together", () => {
  assert.equal(next("Intro:\n- a\nOutro\n", [{ drop: "M1" }]), "- a\nOutro\n");
  assert.equal(next("One\n- a\n> Two\n", [{ drop: "M2" }]), "One\n\n> Two\n");
  assert.equal(next("One\n\nTwo\n\nThree\n", [{ drop: "M2" }]), "One\n\nThree\n");
});

test("OpenClaw's marks of every merged entry stay above the new one", () => {
  const text =
    "<!-- openclaw-memory-lineage:1 -->\n- a\n<!-- openclaw-memory-lineage:2 -->\n- b\n- c\n";
  assert.equal(
    next(text, [{ text: "a and b", from: ["M1", "M2"] }]),
    "<!-- openclaw-memory-lineage:1 -->\n<!-- openclaw-memory-lineage:2 -->\n- a and b\n- c\n",
  );
});

test("a text that looks like a secret is withheld and its blocks stay", () => {
  const secret = "Deploy with --token abc123456";
  const parsed = parse(memory, [
    { text: secret, from: ["M2"] },
    { text: secret, under: "H2" },
    { text: "Dogs", under: "H2" },
  ]);
  assert.equal(parsed.files["MEMORY.md"], memory.replace("- Cats\n", "- Cats\n- Dogs\n"));
  assert.equal(parsed.counts["MEMORY.md"].withheld, 2);
  const summary = parseAnswer(
    JSON.stringify({ "MEMORY.md": [], summary: secret }),
    memory,
    all(memory),
  ).summary;
  assert.equal(summary.includes("abc123456"), false);
});

test("the guard refuses an emptied, gutted or oversized file", () => {
  const list = Array.from(
    { length: 12 },
    (_, i) => `- fact number ${i} ${"x".repeat(80)}`,
  );
  const text = `${list.join("\n")}\n`;
  const check = (items) => memoryGuard(text, parse(text, items));
  assert.equal(dropLimit(12), 3);
  assert.equal(check([{ drop: "M1-M3" }]).ok, true);
  assert.equal(check([{ drop: "M1-M4" }]).reason, "tooMuchLost");
  assert.equal(check([{ text: "all", from: "M1-M12" }]).reason, "tooMuchLost");
  assert.equal(check([{ text: "y".repeat(injectedLimit) }]).reason, "tooLarge");
  assert.equal(
    memoryGuard("- a\n", parse("- a\n", [{ drop: "M1" }])).reason,
    "tooMuchLost",
  );
  assert.equal(memoryGuard("- a\n", parse("- a\n", [])).ok, true);
  assert.equal(leastSize("x".repeat(1000)), 500);
  assert.ok(leastSize("x".repeat(150)) <= 0);
});

test("a file already over the limit may only shrink", () => {
  const text = Array.from({ length: 300 }, (_, i) => `- ${i} ${"x".repeat(96)}\n`).join(
    "",
  );
  assert.ok(text.length > injectedLimit);
  assert.equal(memoryGuard(text, parse(text, [{ drop: "M1-M20" }])).ok, true);
  assert.equal(memoryGuard(text, parse(text, [])).ok, true);
  assert.equal(memoryGuard(text, parse(text, [{ text: "one more" }])).reason, "tooLarge");
});

test("the input names ids, limits, notes and chats, and hides what stays anyway", () => {
  const text = `${memory}\n<!-- private -->\n\n${"long ".repeat(2000)}\n`;
  const { input, open } = openClawDreamInput({
    content: text,
    chats: [
      {
        channel: "web",
        person: "owner",
        messages: [{ role: "person", text: "Hi", at: 1 }],
      },
    ],
    notes: [{ name: "memory/2026-12-25.md", text: "Met Grace", cut: true }],
    room: dreamRoom(),
  });
  assert.match(
    input,
    /\[H2\] ## Likes\n\[M2\] - Tea\n\[M3\] - Green tea\n {2}- from Uji/,
  );
  assert.match(input, /--- memory\/2026-12-25\.md \(newest part\)\nMet Grace/);
  assert.match(input, /--- chat 1 \(web, owner\)\nowner: Hi/);
  assert.match(input, /at most 16000; more than 20000 is refused/);
  assert.doesNotMatch(input, /private/);
  // Too long to show whole: it can only stay.
  assert.match(input, /\[M7\] long .*too long to show/);
  assert.equal(open.has("M7"), false);
  assert.equal(parse(text, [{ drop: "M7" }], open), null);
  assert.ok(openClawDreamInstructions.length < 8000);
});

test("what does not fit the room stays and is counted", () => {
  const text = Array.from({ length: 50 }, (_, i) => `- fact ${i}\n`).join("");
  const room = { ...dreamRoom(), memory: 200 };
  const { input, open } = openClawDreamInput({
    content: text,
    chats: [],
    notes: [],
    room,
  });
  assert.ok(open.size > 5 && open.size < 20);
  assert.match(input, new RegExp(`\\(${50 - open.size} more blocks are not shown`));
  assert.equal(parse(text, [{ drop: "M50" }], open), null);
});

test("the room shrinks for a small model and after nights that failed", () => {
  const full = dreamRoom();
  assert.deepEqual(
    [full.memory, full.notes, full.chats, full.maxTokens],
    [60000, 24000, 58000, 8000],
  );
  assert.deepEqual(dreamRoom({ contextTokens: 200000 }), full);
  const small = dreamRoom({ contextTokens: 16384 });
  assert.equal(small.maxTokens, 4096);
  assert.ok((small.memory + small.notes + small.chats) / 2.5 + 4096 < 16384);
  assert.equal(dreamRoom({ misses: 1 }).chats, 29000);
  assert.deepEqual(dreamRoom({ misses: 9 }), dreamRoom({ misses: 3 }));
});

// One agent's MEMORY.md behind OpenClaw's files port, and a model answering in turn.
function port(content, replies, { hash } = {}) {
  const calls = { asked: [], sets: [], backups: [] };
  const state = { content };
  const file = () => ({
    name: "MEMORY.md",
    ...(state.content === null
      ? { missing: true }
      : { content: state.content, hash: hash ?? sha256(state.content) }),
  });
  const run = (input = {}) =>
    dreamOnce({
      format: openClawDreamFormat,
      agentId: "ap-1",
      chats: [],
      files: {
        get: async ({ name }) => {
          assert.equal(name, "MEMORY.md");
          return { file: file() };
        },
        set: async (write) => {
          calls.sets.push(write);
          if (state.conflict) throw Object.assign(Error("x"), { code: "CONFLICT" });
          state.content = write.content;
          return { file: file() };
        },
      },
      sessions: {
        reviewMemory: async (request) => {
          calls.asked.push(request);
          const reply = replies[Math.min(calls.asked.length, replies.length) - 1];
          if (reply instanceof Error) throw reply;
          return { text: JSON.stringify(reply) };
        },
      },
      backup: (contents) => calls.backups.push(contents),
      ...input,
    });
  return { run, calls, state };
}
const reply = (items) => ({ "MEMORY.md": items, summary: "s" });

test("a night writes over the hash it read, after a copy of what it read", async () => {
  const { run, calls, state } = port(memory, [reply([{ text: "Dogs", under: "H2" }])]);
  const result = await run();
  assert.equal(result.outcome, "applied");
  assert.equal(result.counts["MEMORY.md"].added, 1);
  assert.deepEqual(calls.backups, [{ "MEMORY.md": memory }]);
  assert.equal(calls.sets[0].expectedHash, sha256(memory));
  assert.match(state.content, /- Cats\n- Dogs\n/);
  assert.equal(calls.asked[0].maxTokens, 8000);
});

test("a missing file is written as new; an unchanged one not at all", async () => {
  const fresh = port(null, [reply([{ text: "- Likes tea" }])]);
  assert.equal((await fresh.run()).outcome, "applied");
  assert.equal(fresh.calls.sets[0].expectedMissing, true);
  assert.equal(fresh.state.content, "- Likes tea\n");
  const same = port(memory, [reply([])]);
  assert.equal((await same.run()).outcome, "applied");
  assert.deepEqual(same.calls.sets, []);
});

test("a refused answer is explained and asked once more", async () => {
  const mended = port(memory, [reply([{ drop: "M1-M6" }]), reply([{ drop: "M2" }])]);
  assert.equal((await mended.run()).outcome, "applied");
  assert.equal(mended.calls.asked.length, 2);
  assert.match(mended.calls.asked[1].input, /last answer was refused[\s\S]*emptied/);
  const stubborn = port(memory, [reply([{ drop: "M1-M6" }])]);
  const result = await stubborn.run();
  assert.deepEqual(
    [result.outcome, result.reason, result.file],
    ["discarded", "tooMuchLost", "MEMORY.md"],
  );
  assert.equal(stubborn.calls.asked.length, 2);
  assert.deepEqual(stubborn.calls.sets, []);
  // A second call that fails still leaves the first refusal as the reason.
  const cut = port(memory, [reply([{ drop: "M1-M6" }]), Error("down")]);
  assert.equal((await cut.run()).reason, "tooMuchLost");
});

test("an unreadable answer, a conflict and a file that is no text change nothing", async () => {
  const unreadable = port(memory, ["no"]);
  assert.deepEqual(Object.values(await unreadable.run()).slice(0, 2), [
    "failed",
    "unreadable",
  ]);
  assert.equal(unreadable.calls.asked.length, 2);
  const changed = port(memory, [reply([{ drop: "M2" }])]);
  changed.state.conflict = true;
  assert.equal((await changed.run()).outcome, "conflict");
  assert.equal(changed.state.content, memory);
  const binary = port("caf\uFFFD", [reply([])], { hash: "0".repeat(64) });
  assert.deepEqual(Object.values(await binary.run()).slice(0, 2), [
    "discarded",
    "notText",
  ]);
  assert.deepEqual([binary.calls.asked, binary.calls.sets], [[], []]);
});
