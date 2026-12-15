import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { filterByMods } from "../../server/features/notifications/mod-filter.js";
import {
  buildPayload,
  safeLabel,
  safePreview,
} from "../../server/features/notifications/push-content.js";
import { modFilterableKinds } from "../../server/features/notifications/push-preferences.js";

const guide = fs.readFileSync(
  new URL("../../server/features/mods/guide/mod-guide.md", import.meta.url),
  "utf8",
);

// The guide's table of what a change does, by kind: { suppress, preview, title }.
function guideTable() {
  const rows = new Map();
  for (const line of guide.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const kind = /^`([a-z-]+)`$/.exec(cells[1] ?? "")?.[1];
    if (kind && modFilterableKinds.includes(kind))
      rows.set(kind, { suppress: cells[2], preview: cells[3], title: cells[4] });
  }
  return rows;
}

// What a device set to show previews gets for a notice whose filter changed both texts.
async function shown(kind) {
  const hooks = {
    has: () => true,
    filter: async (_point, value, options) => ({
      value: options.accept({ title: "Mod title", preview: "Mod text" }, value),
      vetoedBy: null,
    }),
  };
  const event = { kind, eventId: "e1" };
  if (kind === "session-message") Object.assign(event, { title: "Own", sessionId: "s" });
  if (kind === "session-completed") event.sessionId = "s";
  if (kind === "pipeline-completed") event.runId = "r";
  await filterByMods({ hooks }, {}, event, null);
  const payload = buildPayload(event, { level: "preview", grouping: true });
  return {
    title: payload.title === "Mod title",
    preview: payload.preview === "Mod text",
  };
}

test("the guide's table says what a change does for each filterable kind", async () => {
  const table = guideTable();
  assert.deepEqual([...table.keys()].sort(), [...modFilterableKinds].sort());
  for (const [kind, row] of table) {
    const effect = await shown(kind);
    assert.equal(row.suppress, "yes", kind);
    assert.equal(row.preview === "yes", effect.preview, `${kind} preview`);
    assert.equal(row.title === "yes", effect.title, `${kind} title`);
  }
});

test("the guide's clipping facts hold", async () => {
  assert.equal([...safePreview("word ".repeat(200))].length, 140);
  assert.equal([...safeLabel("word ".repeat(200), 80)].length, 80);
  assert.equal(safePreview("[repo/app/web] Done"), null);
  assert.equal(safePreview("see docs/api.md"), null);
  assert.equal(safePreview("[web] Done"), "[web] Done");
  assert.match(guide, /first 140\s+characters/);
  assert.match(guide, /first 80\s+characters/);
  assert.match(guide, /at most\s+1024\s+bytes/);
});
