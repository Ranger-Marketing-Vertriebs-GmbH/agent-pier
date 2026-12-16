// The documentation the owner reads on the Mods page (Mods › Documentation): the
// owner's guide (docs/mods.md) and the author guide exactly as `mod_guide` returns it,
// read from the same sources, never copied. The owner's guide may show its own
// screenshots: only the files it references under screenshots/mods-*.png are served.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { problem } from "../../lib/storage.js";
import { serverMessages } from "../../lib/i18n/de.js";
import {
  CHAPTERS,
  START,
  START_LABEL,
  createGuideChapters,
} from "./mod-guide-chapters.js";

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

// A file of the documentation this installation lacks: a 404 without its path.
const missing = () =>
  Object.assign(problem(serverMessages.mods.docsMissing, 404), {
    code: "MOD_DOCS_MISSING",
  });
const readOrNull = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    // Unreadable is missing to the owner; the reason and the path stay on the server.
    return null;
  }
};

export function createModDocs({ docsDir = DOCS, chapters = createGuideChapters() } = {}) {
  const ownerMarkdown = () => readOrNull(path.join(docsDir, "mods.md"));
  return {
    /**
     * Both guides: the owner's (null when this installation lacks it) and the author's
     * start page with every chapter, which ships with the server code.
     */
    read() {
      const markdown = ownerMarkdown();
      return {
        owner:
          markdown === null
            ? null
            : { id: "owner", markdown, images: guideImages(markdown) },
        author: [
          { id: START, label: START_LABEL, markdown: chapters.start() },
          ...CHAPTERS.filter((entry) => entry.topic !== "all").map(
            ({ topic, label }) => ({
              id: topic,
              label,
              markdown: chapters.chapter(topic),
            }),
          ),
        ],
      };
    },
    /** The file of a screenshot the owner's guide references; MOD_DOCS_MISSING if none. */
    image(name) {
      const image = `screenshots/${name}`;
      const markdown = ownerMarkdown();
      if (markdown === null || !guideImages(markdown).includes(image)) throw missing();
      const file = path.join(docsDir, image);
      if (!fs.existsSync(file)) throw missing();
      return file;
    },
  };
}
