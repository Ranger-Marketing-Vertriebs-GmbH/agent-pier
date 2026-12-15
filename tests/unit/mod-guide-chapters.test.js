import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  CHAPTERS,
  CHAPTER_OF,
  START,
  createGuideChapters,
  splitGuide,
} from "../../server/features/mods/mod-guide-chapters.js";

const source = fs.readFileSync(
  new URL("../../server/features/mods/guide/mod-guide.md", import.meta.url),
  "utf8",
);
const chapters = createGuideChapters();
const bytes = (text) => Buffer.byteLength(text);

test("guide chapters: every section is in exactly one chapter or the start page", () => {
  const known = new Set([START, ...CHAPTERS.map((entry) => entry.topic)]);
  const sections = chapters.sections();
  assert.ok(sections.length > 25);
  for (const section of sections)
    assert.ok(known.has(section.chapter), `${section.title} has no chapter`);
  // A new `##` section needs a decision, not the chapter of the section above it.
  for (const section of sections.filter((entry) => entry.level <= 2))
    assert.ok(
      Object.hasOwn(CHAPTER_OF, section.title),
      `add "${section.title}" to CHAPTER_OF in mod-guide-chapters.js`,
    );
  // Every named heading exists; a typo would silently inherit.
  const titles = new Set(sections.map((section) => section.title));
  for (const title of Object.keys(CHAPTER_OF))
    assert.ok(titles.has(title), `CHAPTER_OF names a missing heading: ${title}`);
  // The sections cut the file without loss or overlap.
  assert.equal(
    sections
      .map((section) => section.text)
      .join("\n")
      .replace(/\n+/g, "\n")
      .trimEnd(),
    source.replace(/\n+/g, "\n").trimEnd(),
  );
  // Each section's text appears in exactly one served chapter (the start page included).
  const served = [
    START,
    ...CHAPTERS.map((entry) => entry.topic).filter((t) => t !== "all"),
  ];
  for (const section of sections) {
    const homes = served.filter((name) =>
      sections.some((other) => other.chapter === name && other === section),
    );
    assert.equal(homes.length, 1, section.title);
  }
});

test("guide chapters: the start page stays small and names every topic", () => {
  const start = chapters.start();
  assert.ok(bytes(start) < 20_000, `start page is ${bytes(start)} bytes`);
  for (const entry of chapters.topics())
    assert.ok(start.includes(`| \`${entry.topic}\` |`), entry.topic);
  for (const heading of [
    "What mods cannot do",
    "## Workflow",
    "## The manifest",
    "## Permissions",
  ])
    assert.ok(start.includes(heading), heading);
  assert.match(start, /web part.*read `web` before writing any code/);
  assert.match(start, /read `web` and `parts`/);
  assert.ok(!start.includes("## Host API"));
});

test("guide chapters: a chapter holds its headings, all holds the whole guide", () => {
  assert.match(chapters.chapter("server"), /## Host API[\s\S]*## Limits/);
  assert.match(
    chapters.chapter("web"),
    /### `activate\(api\)`[\s\S]*#### `api.routes.add/,
  );
  assert.match(
    chapters.chapter("hooks"),
    /^## Server hooks[\s\S]*### Example: a turn counter/,
  );
  assert.ok(!chapters.chapter("server").includes("## Server hooks"));
  assert.match(chapters.start(), /read \`hooks\`/);
  assert.ok(!source.includes("**No hooks.**"));
  assert.match(chapters.chapter("parts"), /#### `chat.composer` – version 1/);
  assert.match(chapters.chapter("routes-live"), /^### Routes and live topics/);
  assert.match(chapters.chapter("checking"), /### Web part mistakes/);
  assert.equal(chapters.chapter("all"), source);
  assert.equal(chapters.chapter("nope"), null);
  for (const entry of CHAPTERS) assert.ok(bytes(chapters.chapter(entry.topic)) > 500);
  // A link to another chapter becomes a pointer; dead anchors do not remain.
  assert.ok(!/\]\(#/.test(chapters.chapter("server")));
  assert.match(chapters.start(), /\(`mod_guide \{ topic: "web" \}`\)/);
});

test("guide chapters: headings inside code fences do not start a section", () => {
  const sections = splitGuide("# T\n\n```\n# not a heading\n```\n\n## Workflow\nx\n");
  assert.deepEqual(
    sections.map((section) => section.title),
    ["T", "Workflow"],
  );
});
