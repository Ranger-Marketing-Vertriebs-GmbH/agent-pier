// Mods › Documentation (ModsDocs.jsx): which document a route shows, the anchors of
// its headings, and what becomes of its links and images. The documents come from
// GET /api/mods/docs (server/features/mods/mod-docs.js) and stay English.

/** The owner's guide; the route without a topic shows it too. */
export const OWNER = "owner";

/** A heading's anchor as GitHub and the mod guide's cutting form it. */
export const headingSlug = (text) =>
  String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, "")
    .replace(/ /g, "-");

/** The id a heading carries on the page; prefixed so no other element shares it. */
export const anchorId = (slug) => `mods-doc-${slug}`;

/**
 * The anchor of every heading by its line (1-based), outside code fences. A repeated
 * heading gets -2, -3 …, so ids stay unique and a link to the slug finds the first.
 */
export function headingAnchors(markdown) {
  const anchors = new Map();
  const seen = new Map();
  let fenced = false;
  String(markdown)
    .split("\n")
    .forEach((line, index) => {
      if (line.startsWith("```")) fenced = !fenced;
      const heading = !fenced && /^#{1,6} (.+)$/.exec(line);
      if (!heading) return;
      const slug = headingSlug(heading[1].replace(/`/g, ""));
      const count = (seen.get(slug) ?? 0) + 1;
      seen.set(slug, count);
      anchors.set(index + 1, count === 1 ? slug : `${slug}-${count}`);
    });
  return anchors;
}

/** A document heading one level below the page's own h1, never beyond h6. */
export const shownLevel = (level) => Math.min(level + 1, 6);

/** The plain text of rendered Markdown children. */
export function textOf(children) {
  if (children === null || children === undefined || typeof children === "boolean")
    return "";
  if (Array.isArray(children)) return children.map(textOf).join("");
  if (typeof children === "object") return textOf(children.props?.children);
  return String(children);
}

/**
 * A link of a document: a heading on this page (`anchor`), a web address (`external`),
 * or a relative link to another repository document, shown as its label (`text`),
 * because those files are not part of the app.
 */
export function docLink(href) {
  const value = String(href ?? "");
  if (/^#[\p{L}\p{N}-]+$/u.test(value)) return { kind: "anchor", id: value.slice(1) };
  if (/^https?:\/\//i.test(value)) return { kind: "external" };
  return { kind: "text" };
}

/** The address of a screenshot the owner's guide may show, or null (blocked). */
export function docImage(src, images) {
  const value = String(src ?? "");
  if (!Array.isArray(images) || !images.includes(value)) return null;
  return `/api/mods/docs/images/${encodeURIComponent(value.slice("screenshots/".length))}`;
}

const validDoc = (doc) =>
  Boolean(doc) && typeof doc.id === "string" && typeof doc.markdown === "string";

/**
 * The answer of /api/mods/docs, or null when it is not one. `owner` is null when this
 * installation lacks the owner's guide; author chapters carry the server's label.
 */
export function docsView(answer) {
  if (!answer || !Array.isArray(answer.author)) return null;
  const author = answer.author
    .filter((doc) => validDoc(doc) && typeof doc.label === "string")
    .map((doc) => ({ ...doc, title: doc.label }));
  return {
    owner: validDoc(answer.owner)
      ? { ...answer.owner, images: answer.owner.images ?? [] }
      : null,
    author,
  };
}

/**
 * The document a topic names (none: the owner's guide, titled `ownerTitle`), `{ missing }`
 * when the owner's guide is not installed, or null when there is no such document.
 */
export function chosenDoc(view, topic, ownerTitle = "") {
  if (!view) return null;
  if (!topic || topic === OWNER)
    return view.owner
      ? { ...view.owner, title: ownerTitle, author: false }
      : { id: OWNER, title: ownerTitle, missing: true };
  const doc = view.author.find((entry) => entry.id === topic);
  return doc ? { ...doc, images: [], author: true } : null;
}
