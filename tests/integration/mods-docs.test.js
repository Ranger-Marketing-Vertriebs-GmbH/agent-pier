import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { applicationFixture } from "../helpers/application.js";
import { issue, connect, selection } from "../helpers/session-mcp.js";
import { signedInUser } from "../helpers/users.js";
import os from "node:os";
import path from "node:path";
import { CHAPTERS } from "../../server/features/mods/mod-guide-chapters.js";
import { createModDocs } from "../../server/features/mods/mod-docs.js";

const timeout = 60000;
const author = {
  tool: "claude",
  choices: {
    ...selection(["catalog:read", "mods:author"]),
    accountIds: ["local-claude"],
  },
};
const guideOf = (result) =>
  (result.structuredContent ?? JSON.parse(result.content[0].text)).guide;

test(
  "Mods › Documentation shows the author guide exactly as mod_guide returns it",
  { timeout },
  async (t) => {
    const f = await applicationFixture(t);
    const response = await f.request("/api/mods/docs");
    assert.equal(response.status, 200);
    const docs = await response.json();
    const client = await connect(t, f, await issue(f, author));
    const call = (args) => client.callTool({ name: "mod_guide", arguments: args });

    const topics = CHAPTERS.map((entry) => entry.topic).filter(
      (topic) => topic !== "all",
    );
    assert.deepEqual(
      docs.author.map((chapter) => chapter.id),
      ["start", ...topics],
    );
    assert.equal(docs.author[0].markdown, guideOf(await call({})));
    for (const chapter of docs.author.slice(1))
      assert.equal(chapter.markdown, guideOf(await call({ topic: chapter.id })));
    assert.deepEqual(
      docs.author.map((chapter) => chapter.label),
      [
        "Start here: workflow, manifest, permissions",
        ...CHAPTERS.filter((entry) => entry.topic !== "all").map((entry) => entry.label),
      ],
    );
    assert.equal(
      docs.author.find((chapter) => chapter.id === "hooks").label,
      "Server hooks",
    );
    // The labels are the page's: mod_guide lists topics without them.
    const unknown = await call({ topic: "nope" });
    const listed = (unknown.structuredContent ?? JSON.parse(unknown.content[0].text))
      .topics;
    assert.ok(listed.every((entry) => !("label" in entry)));

    const owner = await fs.readFile(
      new URL("../../docs/mods.md", import.meta.url),
      "utf8",
    );
    assert.equal(docs.owner.markdown, owner);
    assert.ok(docs.owner.images.includes("screenshots/mods-page.png"));
  },
);

test(
  "only the screenshots the owner's guide references are served, to the owner only",
  { timeout },
  async (t) => {
    const f = await applicationFixture(t);
    const referenced = await f.request("/api/mods/docs/images/mods-page.png");
    assert.equal(referenced.status, 200);
    assert.match(referenced.headers.get("content-type"), /^image\/png/);
    const bytes = Buffer.from(await referenced.arrayBuffer());
    assert.deepEqual(
      bytes,
      await fs.readFile(new URL("../../docs/screenshots/mods-page.png", import.meta.url)),
    );
    for (const name of [
      // A screenshot of another guide.
      "pipeline-permissions.png",
      "..%2Fmods.md",
      "..%2F..%2Fpackage.json",
      "mods-page.png%00",
    ])
      assert.equal((await f.request(`/api/mods/docs/images/${name}`)).status, 404, name);

    const { cookie } = await signedInUser(f);
    for (const path of ["/mods/docs", "/mods/docs/images/mods-page.png"]) {
      const response = await f.request(`/api${path}`, { headers: { cookie } });
      assert.ok([403, 404].includes(response.status), path);
    }
  },
);

test("an installation without the owner's guide still shows the author guide", async (t) => {
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-mod-docs-"));
  t.after(() => fs.rm(empty, { recursive: true, force: true }));
  const docs = createModDocs({ docsDir: empty });
  const read = docs.read();
  assert.equal(read.owner, null);
  assert.equal(read.author[0].id, "start");
  assert.throws(() => docs.image("mods-page.png"), {
    code: "MOD_DOCS_MISSING",
    status: 404,
  });
  // Referenced but not shipped: the same 404, never the server path.
  await fs.writeFile(path.join(empty, "mods.md"), "![a](screenshots/mods-page.png)\n");
  assert.throws(
    () => docs.image("mods-page.png"),
    (error) => error.code === "MOD_DOCS_MISSING" && !error.message.includes(empty),
  );
});

test("an owner's guide that cannot be read counts as missing", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-mod-docs-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  // A folder where the file should be: reading fails with EISDIR, not ENOENT.
  await fs.mkdir(path.join(dir, "mods.md"));
  const read = createModDocs({ docsDir: dir }).read();
  assert.equal(read.owner, null);
  assert.equal(read.author[0].id, "start");
});
