// mod_guide's chapters: the one Markdown guide (guide/mod-guide.md) cut along its
// `##` and `###` headings. The start page is the chapters every mod needs plus a table
// of the others; `mod_guide { topic }` returns one chapter. There is no second copy of
// the text: a heading's chapter comes from CHAPTER_OF below, and a heading not listed
// there belongs to the chapter of the heading above it. Every `##` heading is listed
// (a test requires it), so a new section never joins a chapter by accident.
import fs from "node:fs";

const GUIDE = new URL("./guide/mod-guide.md", import.meta.url);

/** The start page's own chapter name; not a topic of `mod_guide { topic }`. */
export const START = "start";
/** The start page's name in Mods › Documentation (mod-docs.js); mod_guide does not show it. */
export const START_LABEL = "Start here: workflow, manifest, permissions";

/** Heading text -> chapter. Unlisted headings inherit the chapter of the heading above. */
export const CHAPTER_OF = {
  "AgentPier mod guide (API version 1)": START,
  "What mods cannot do in this version": START,
  Workflow: START,
  "The manifest: `mod.json`": START,
  Permissions: START,
  "The client library": "server",
  "Host API": "server",
  "Server hooks": "hooks",
  "Rules of the process": "server",
  Limits: "server",
  "The web part": "web",
  "A complete example": "web-example",
  "`activate(api)`": "web",
  "The `api` object": "web",
  Parts: "parts",
  "Routes and live topics": "routes-live",
  "Checking a web part": "checking",
  "Web part mistakes": "checking",
};

/**
 * The chapters after the start page: name, when to read it (the start page's table) and
 * the label Mods › Documentation lists it by (not part of mod_guide's answers).
 */
export const CHAPTERS = [
  {
    topic: "server",
    label: "Server part and client library",
    when: "a mod with tools or a background process: the client library, tool handlers, every host API call with its permission, process rules and limits.",
  },
  {
    topic: "hooks",
    label: "Server hooks",
    when: "a mod that reacts to a finished session turn or pipeline run, or changes or suppresses notifications: the hook points, what each gets and returns, who is told, timeouts and a complete example.",
  },
  {
    topic: "web",
    label: "Web part",
    when: "a mod with a web part: its rules and the whole `api` object (pages, menu, search, commands, tokens, icons, texts). Read it before writing web code.",
  },
  {
    topic: "web-example",
    label: "A complete web example",
    when: "a complete, working web part with its server routes, to copy from.",
  },
  {
    topic: "parts",
    label: "Replacing parts of the app",
    when: "a mod that replaces or wraps a built-in part of the app (today the chat input, `chat.composer`) or adds to a named place; also read `web`.",
  },
  {
    topic: "routes-live",
    label: "Routes and live topics",
    when: "a web part that talks to its own process: routes, live topics and what the page reads.",
  },
  {
    topic: "checking",
    label: "Checking and common mistakes",
    when: "after the first draft: what `mod_check` verifies, updates, failures and the common mistakes in a web part.",
  },
  {
    topic: "all",
    label: "The whole guide",
    when: "the whole guide in one answer (large; the start page and the chapters above are smaller).",
  },
];

/** Names looked up instead of guessed (see mod-guide-topics.js). */
export const LOOKUPS = [
  {
    topic: "tokens",
    when: "design token names and their value rules, for `api.tokens.set`.",
  },
  {
    topic: "icons",
    when: "icon names, for `api.sidebar.add`, `api.ui.Icon` and `api.icons.replace`.",
  },
  {
    topic: "texts",
    when: "UI texts and their keys by `query`, for `api.messages.override` (needs `query`).",
  },
];

const slugOf = (title) =>
  title
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .replace(/ /g, "-");

/**
 * The guide's sections in document order: { title, level, slug, chapter, text }.
 * Headings inside code fences are not headings.
 */
export function splitGuide(markdown) {
  const sections = [];
  let fenced = false;
  let current = null;
  let chapter = null;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    const heading = !fenced && /^(#{1,3}) (.+)$/.exec(line);
    if (heading) {
      const title = heading[2];
      chapter = CHAPTER_OF[title] ?? chapter;
      current = {
        title,
        level: heading[1].length,
        slug: slugOf(title),
        chapter,
        lines: [],
      };
      sections.push(current);
    }
    current?.lines.push(line);
  }
  return sections.map(({ lines, ...section }) => ({
    ...section,
    text: lines.join("\n"),
  }));
}

/** The topic names `mod_guide` answers: chapters, `all` and the name lookups. */
export const topicNames = () => [
  ...CHAPTERS.map((entry) => entry.topic),
  ...LOOKUPS.map((entry) => entry.topic),
];

export function createGuideChapters({ read } = {}) {
  let source = null;
  let sections = null;
  const load = () => {
    source ??= read ? read() : fs.readFileSync(GUIDE, "utf8");
    sections ??= splitGuide(source);
    return sections;
  };

  // An in-page link to a heading of another chapter becomes a pointer to the topic.
  function relink(text, chapter) {
    const bySlug = new Map(load().map((section) => [section.slug, section.chapter]));
    return text.replace(/\[([^\]]+)\]\(#([a-z0-9-]+)\)/g, (link, label, slug) => {
      const target = bySlug.get(slug);
      if (!target || target === chapter) return label;
      const topic = target === START ? "" : ` { topic: "${target}" }`;
      return `${label} (\`mod_guide${topic}\`)`;
    });
  }

  const join = (chapter) =>
    relink(
      load()
        .filter((section) => section.chapter === chapter)
        .map((section) => section.text.replace(/\n+$/, ""))
        .join("\n\n"),
      chapter,
    ) + "\n";

  const row = ({ topic, when }) => `| \`${topic}\` | ${when} |`;

  const table = () =>
    [
      "## Further chapters",
      "",
      'Read a chapter with `mod_guide { topic: "<name>" }`. What you need depends on the kind of mod:',
      "",
      "- A mod with tools or a background process (a `server` entry): read `server` before writing the code.",
      "- A mod that reacts to finished turns or runs, or filters notifications: read `hooks` (and `server`).",
      "- A mod with a web part (`web: true`, a `web` entry): read `web` before writing any code, and `routes-live` if its pages talk to the mod's process.",
      "- A mod that replaces or wraps a built-in part of the app (for example the chat input): read `web` and `parts`.",
      "- Always, before `mod_install`: skim `checking`.",
      "",
      "| Topic | Read it for |",
      "| --- | --- |",
      ...CHAPTERS.map(row),
      ...LOOKUPS.map(row),
      "",
    ].join("\n");

  return {
    /** The start page: the chapters every mod needs, then the table of the rest. */
    start: () => `${join(START)}\n${table()}`,
    /** One chapter by topic name (`all`: the whole guide), or null. */
    chapter(topic) {
      if (topic === "all")
        return load()
          .map((section) => section.text)
          .join("\n");
      if (!CHAPTERS.some((entry) => entry.topic === topic)) return null;
      return join(topic);
    },
    sections: () => load(),
    // Labels are the page's; mod_guide lists topics with when to read them.
    topics: () => [...CHAPTERS, ...LOOKUPS].map(({ topic, when }) => ({ topic, when })),
  };
}
