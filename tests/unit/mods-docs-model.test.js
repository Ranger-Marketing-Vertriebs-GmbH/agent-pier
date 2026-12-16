import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {
  OWNER,
  anchorId,
  chosenDoc,
  docImage,
  docLink,
  docsView,
  headingAnchors,
  headingSlug,
  shownLevel,
  textOf,
} from "../../web/features/mods/mods-docs-model.js";
import { createGuideChapters } from "../../server/features/mods/mod-guide-chapters.js";

test("heading anchors match the slugs the mod guide's own links use", () => {
  for (const section of createGuideChapters().sections())
    assert.equal(headingSlug(section.title), section.slug, section.title);
  assert.equal(
    headingSlug("Reacting to events and notifications"),
    "reacting-to-events-and-notifications",
  );
  assert.equal(headingSlug("The manifest: `mod.json`"), "the-manifest-modjson");
  assert.equal(anchorId("parts"), "mods-doc-parts");
});

test("the text of rendered children", () => {
  assert.equal(
    textOf(["The ", React.createElement("code", null, "api"), " object", null, false]),
    "The api object",
  );
  assert.equal(textOf(7), "7");
});

test("links: own headings stay links, other repository documents become text", () => {
  assert.deepEqual(docLink("#the-web-part"), { kind: "anchor", id: "the-web-part" });
  assert.deepEqual(docLink("https://example.com/a"), { kind: "external" });
  for (const href of [
    "architecture.md#mods",
    "adr/0019-agentpier-mods.md",
    "mods/examples/reminders/README.md",
    "../README.md",
    "javascript:alert(1)",
    "",
    undefined,
  ])
    assert.deepEqual(docLink(href), { kind: "text" }, String(href));
});

test("images: only the screenshots the guide lists are shown", () => {
  const images = ["screenshots/mods-page.png"];
  assert.equal(
    docImage("screenshots/mods-page.png", images),
    "/api/mods/docs/images/mods-page.png",
  );
  for (const src of [
    "screenshots/mods-web-page.png",
    "https://example.com/x.png",
    "../screenshots/mods-page.png",
    undefined,
  ])
    assert.equal(docImage(src, images), null, String(src));
  assert.equal(docImage("screenshots/mods-page.png", undefined), null);
});

test("the route's topic picks the document; unknown topics find none", () => {
  const view = docsView({
    owner: { id: "owner", markdown: "# Mods", images: ["a"] },
    author: [
      { id: "start", label: "Start here", markdown: "# Guide" },
      { id: "hooks", label: "Server hooks", markdown: "## Server hooks" },
      { id: "broken" },
      { id: "unlabelled", markdown: "x" },
    ],
  });
  assert.deepEqual(
    view.author.map((doc) => [doc.id, doc.title]),
    [
      ["start", "Start here"],
      ["hooks", "Server hooks"],
    ],
  );
  assert.equal(chosenDoc(view, undefined, "How mods work").id, OWNER);
  assert.equal(chosenDoc(view, OWNER, "How mods work").title, "How mods work");
  assert.equal(chosenDoc(view, OWNER).author, false);
  assert.deepEqual(chosenDoc(view, OWNER).images, ["a"]);
  const hooks = chosenDoc(view, "hooks");
  assert.equal(hooks.author, true);
  assert.deepEqual(hooks.images, []);
  assert.equal(chosenDoc(view, "nope"), null);
  assert.equal(chosenDoc(null, "hooks"), null);
  assert.equal(docsView(null), null);
  assert.equal(docsView({ owner: null }), null);
});

test("without the owner's guide the author chapters still show", () => {
  const view = docsView({
    owner: null,
    author: [{ id: "start", label: "Start here", markdown: "# Guide" }],
  });
  assert.equal(view.owner, null);
  assert.deepEqual(chosenDoc(view, undefined, "How mods work"), {
    id: OWNER,
    title: "How mods work",
    missing: true,
  });
  assert.equal(chosenDoc(view, "start").title, "Start here");
});

test("headings sit one level down and repeated ones get their own anchor", () => {
  assert.deepEqual([1, 2, 5, 6].map(shownLevel), [2, 3, 6, 6]);
  const anchors = headingAnchors(
    [
      "# Mods",
      "",
      "## Permissions",
      "```",
      "## not a heading",
      "```",
      "### Permissions",
      "## The `api` object",
    ].join("\n"),
  );
  assert.deepEqual(
    [...anchors],
    [
      [1, "mods"],
      [3, "permissions"],
      [7, "permissions-2"],
      [8, "the-api-object"],
    ],
  );
});
