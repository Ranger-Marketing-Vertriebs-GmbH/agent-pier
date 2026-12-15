import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { approveShown, running, setup } from "../helpers/mods.js";

// The quick-notes example of docs/mods/examples/, written only against the mod guide:
// the proof that a web part, routes, a live topic and a tool work together.
const EXAMPLE = new URL("../../docs/mods/examples/quick-notes/", import.meta.url)
  .pathname;
const timeout = 60000;

async function installQuickNotes(t) {
  const context = await setup(t);
  const { f, cwd, mods } = context;
  const invalidated = [];
  const invalidate = f.application.live.invalidate.bind(f.application.live);
  f.application.live.invalidate = (topic, ...rest) => {
    invalidated.push(topic);
    return invalidate(topic, ...rest);
  };
  await fs.cp(EXAMPLE, path.join(cwd, "quick-notes"), { recursive: true });
  const answer = await mods.submit({ sessionId: "s1", path: "quick-notes" });
  assert.equal(answer.outcome, "pending");
  const { pending } = mods.get("quick-notes");
  // A new mod's request is "new" as a whole; its web part is in the manifest the owner
  // approves (web:new marks a web part added to an installed mod).
  assert.deepEqual(pending.widening, ["new"]);
  assert.equal(pending.manifest.web, "web/main.mjs");
  // Only what the mod uses.
  assert.deepEqual(pending.manifest.permissions, ["tools", "storage", "routes", "live"]);
  await approveShown(mods, "quick-notes");
  await mods.setEnabled("quick-notes", true);
  await running(mods, "quick-notes");
  const api = (urlPath, options) => f.request(`/api/mods/quick-notes${urlPath}`, options);
  const call = (tool, input) =>
    mods.callTool(`mod__quick_notes__${tool}`, input, {
      sessionId: "s1",
      cli: "claude",
      projectId: null,
    });
  return { ...context, api, call, invalidated };
}

test("quick-notes: the approved example serves its web entry", { timeout }, async (t) => {
  const { api, mods } = await installQuickNotes(t);
  const { entry } = mods.list()[0].web;
  const revision = mods.get("quick-notes").revision;
  assert.equal(entry, `/api/mods/quick-notes/web/${revision}/main.mjs`);
  const response = await api(`/web/${revision}/main.mjs`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /export function activate\(api\)/);
});

test(
  "quick-notes: a note posted to the route is listed and signals the topic",
  { timeout },
  async (t) => {
    const { api, invalidated } = await installQuickNotes(t);
    const empty = await api("/x/notes");
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { notes: [] });
    invalidated.length = 0;
    const posted = await api("/x/notes", {
      method: "POST",
      body: { text: "  Buy milk  " },
    });
    assert.equal(posted.status, 200);
    const { note } = await posted.json();
    assert.equal(note.text, "Buy milk");
    assert.match(note.id, /^[a-f0-9]{10}$/);
    assert.ok(invalidated.includes("mod.quick-notes.notes"), invalidated.join(","));
    const listed = await (await api("/x/notes")).json();
    assert.deepEqual(
      listed.notes.map((item) => item.text),
      ["Buy milk"],
    );
    const live = await (await api("/live/notes")).json();
    assert.deepEqual(
      live.notes.map((item) => item.id),
      [note.id],
    );
  },
);

test(
  "quick-notes: bad text is a 400, an unknown id a 404, a delete removes",
  { timeout },
  async (t) => {
    const { api } = await installQuickNotes(t);
    for (const body of [{}, { text: "   " }, { text: "x".repeat(1001) }, { text: 5 }]) {
      const answer = await api("/x/notes", { method: "POST", body });
      assert.equal(answer.status, 400, JSON.stringify(body));
      assert.match((await answer.json()).error, /1 to 1000 characters/);
    }
    const missing = await api("/x/notes/0123456789", { method: "DELETE" });
    assert.equal(missing.status, 404);
    const { note } = await (
      await api("/x/notes", { method: "POST", body: { text: "Gone soon" } })
    ).json();
    const deleted = await api(`/x/notes/${note.id}`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), { deleted: note.id });
    assert.deepEqual(await (await api("/x/notes")).json(), { notes: [] });
  },
);

test(
  "quick-notes: a session adds a note with add_note, kept across a restart",
  { timeout },
  async (t) => {
    const { api, call, mods } = await installQuickNotes(t);
    const added = await call("add_note", { text: "From a session" });
    assert.match(added.id, /^[a-f0-9]{10}$/);
    await mods.setEnabled("quick-notes", false);
    await mods.setEnabled("quick-notes", true);
    await running(mods, "quick-notes");
    const { notes } = await (await api("/x/notes")).json();
    assert.deepEqual(
      notes.map((item) => [item.id, item.text]),
      [[added.id, "From a session"]],
    );
  },
);
