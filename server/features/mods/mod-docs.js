// The documentation the owner reads on the Mods page (Mods › Documentation): the
// owner's guide (docs/mods.md) and the author guide exactly as `mod_guide` returns it,
// read from the same sources, never copied. The owner's guide may show its own
// screenshots: only the files it references under screenshots/mods-*.png are served.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CHAPTERS, START, createGuideChapters } from "./mod-guide-chapters.js";

const DOCS = fileURLToPath(new URL("../../../docs/", import.meta.url));
/** The owner's guide and its images, relative to the repository (the release ships them). */
export const OWNER_GUIDE = "docs/mods.md";
const IMAGE = /!\[[^\]]*\]\((screenshots\/mods-[a-z0-9-]+\.png)\)/g;

/** The screenshots a Markdown document references, as `screenshots/<name>.png`. */
export const guideImages = (markdown) => [
  ...new Set([...markdown.matchAll(IMAGE)].map((match) => match[1])),
];

/** The files under `docs/` an installation needs for the page, relative to the repo. */
export const ownerGuideFiles = (root) => {
  const markdown = fs.readFileSync(path.join(root, OWNER_GUIDE), "utf8");
  return [OWNER_GUIDE, ...guideImages(markdown).map((image) => `docs/${image}`)];
};

const firstHeading = (markdown) => /^#{1,3} (.+)$/m.exec(markdown)?.[1] ?? "";

export function createModDocs({ docsDir = DOCS, chapters = createGuideChapters() } = {}) {
  const ownerMarkdown = () => fs.readFileSync(path.join(docsDir, "mods.md"), "utf8");
  const titleOf = (chapter) =>
    chapters.sections().find((section) => section.chapter === chapter)?.title ?? chapter;
  return {
    /** Both guides: the owner's and the author's start page with every chapter. */
    read() {
      const markdown = ownerMarkdown();
      return {
        owner: {
          id: "owner",
          title: firstHeading(markdown),
          markdown,
          images: guideImages(markdown),
        },
        author: [
          { id: START, title: titleOf(START), markdown: chapters.start() },
          ...CHAPTERS.filter((entry) => entry.topic !== "all").map(({ topic }) => ({
            id: topic,
            title: titleOf(topic),
            markdown: chapters.chapter(topic),
          })),
        ],
      };
    },
    /** The file of a screenshot the owner's guide references, or null. */
    image(name) {
      const image = `screenshots/${name}`;
      if (!guideImages(ownerMarkdown()).includes(image)) return null;
      return path.join(docsDir, image);
    },
  };
}
