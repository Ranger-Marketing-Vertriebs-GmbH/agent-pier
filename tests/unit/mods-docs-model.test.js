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
  headingSlug,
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
    owner: { id: "owner", title: "Mods", markdown: "# Mods", images: ["a"] },
    author: [
      { id: "start", title: "Guide", markdown: "# Guide" },
      { id: "hooks", title: "Server hooks", markdown: "## Server hooks" },
      { id: "broken" },
    ],
  });
  assert.deepEqual(
    view.author.map((doc) => doc.id),
    ["start", "hooks"],
  );
  assert.equal(chosenDoc(view, undefined).id, OWNER);
  assert.equal(chosenDoc(view, OWNER).author, false);
  assert.deepEqual(chosenDoc(view, OWNER).images, ["a"]);
  const hooks = chosenDoc(view, "hooks");
  assert.equal(hooks.author, true);
  assert.deepEqual(hooks.images, []);
  assert.equal(chosenDoc(view, "nope"), null);
  assert.equal(chosenDoc(null, "hooks"), null);
  assert.equal(docsView({ owner: null, author: [] }), null);
  assert.equal(docsView(null), null);
});
