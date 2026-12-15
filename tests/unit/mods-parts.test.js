import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PARTS,
  partVersion,
  resolvePart,
  skippedMods,
} from "../../web/lib/mods/parts.js";

const item = (mode, modId, version, cli) => ({
  part: "chat.composer",
  mode,
  version,
  component: () => null,
  cli: cli ?? null,
  modId,
});
const replace = (modId, version, cli) => item("replace", modId, version, cli);
const wrap = (modId, version, cli) => item("wrap", modId, version, cli);

test("the host table names the parts and their versions", () => {
  assert.deepEqual({ ...PARTS }, { "chat.composer": { version: 1 } });
  assert.ok(Object.isFrozen(PARTS));
  assert.equal(partVersion("chat.composer"), 1);
  assert.equal(partVersion("nope.part"), undefined);
});

test("the later mod in the owner's order wins a replacement and the loser is shadowed", () => {
  const items = [replace("a", 1), replace("b", 1)]; // registry order = owner order
  const { replace: winner, shadowed } = resolvePart(items, "chat.composer", {
    tool: "claude",
  });
  assert.equal(winner.modId, "b");
  assert.deepEqual(
    shadowed.map(({ item: one, by }) => [one.modId, by]),
    [["a", "b"]],
  );
});

test("a CLI-conditioned replacement applies only in a session of that CLI", () => {
  const items = [replace("a", 1), replace("b", 1, ["codex"])];
  assert.equal(
    resolvePart(items, "chat.composer", { tool: "claude" }).replace.modId,
    "a",
  );
  assert.equal(resolvePart(items, "chat.composer", { tool: "codex" }).replace.modId, "b");
  assert.equal(resolvePart(items, "chat.composer", null).replace.modId, "a");
});

test("an override written for another version is skipped, never applied", () => {
  const {
    replace: winner,
    wraps,
    skipped,
  } = resolvePart([replace("a", 2), wrap("b", 7)], "chat.composer", { tool: "claude" });
  assert.equal(winner, null);
  assert.deepEqual(wraps, []);
  assert.deepEqual(
    skipped.map((one) => one.modId),
    ["a", "b"],
  );
});

test("wrappers keep the owner's order and items of other parts are ignored", () => {
  const items = [wrap("a", 1), wrap("b", 1), { ...wrap("c", 1), part: "other.part" }];
  assert.deepEqual(
    resolvePart(items, "chat.composer", { tool: "claude" }).wraps.map((one) => one.modId),
    ["a", "b"],
  );
});

test("shadowed holds only replacements that apply to this rendering", () => {
  const items = [replace("a", 1, ["codex"]), replace("b", 2), replace("c", 1)];
  const result = resolvePart(items, "chat.composer", { tool: "claude" });
  assert.equal(result.replace.modId, "c");
  assert.deepEqual(result.shadowed, []);
  assert.deepEqual(
    result.skipped.map((one) => one.modId),
    ["b"],
  );
});

test("an unknown part resolves to nothing", () => {
  const result = resolvePart([replace("a", 1)], "nope.part", null);
  assert.deepEqual(result, { replace: null, wraps: [], skipped: [], shadowed: [] });
});

test("the mod guide documents every part with a heading for its current version", async () => {
  const { readFile } = await import("node:fs/promises");
  const guide = await readFile(
    new URL("../../server/features/mods/guide/mod-guide.md", import.meta.url),
    "utf8",
  );
  for (const [id, { version }] of Object.entries(PARTS)) {
    assert.ok(
      guide.includes(`\n#### \`${id}\` – version ${version}\n`),
      `the guide lacks the heading for part ${id}, version ${version}`,
    );
  }
});

test("skippedMods lists one entry per mod, in order, with the CLI condition applied", () => {
  const old = (modId, extra = {}) => ({
    ...replace(modId, 2),
    modName: `Mod ${modId}`,
    ...extra,
  });
  const items = [
    old("a"),
    old("a", { mode: "wrap" }),
    old("b", { cli: ["codex"] }),
    old("c", { part: "other.part" }),
    old("d", { modName: undefined }),
    replace("e", 1),
  ];
  const names = (session) =>
    skippedMods(items, "chat.composer", session).map(({ modId, modName }) => [
      modId,
      modName,
    ]);
  assert.deepEqual(names({ tool: "codex" }), [
    ["a", "Mod a"],
    ["b", "Mod b"],
    ["d", "d"],
  ]);
  assert.deepEqual(names({ tool: "claude" }), [
    ["a", "Mod a"],
    ["d", "d"],
  ]);
  assert.deepEqual(names(null), [
    ["a", "Mod a"],
    ["d", "d"],
  ]);
  assert.deepEqual(skippedMods([replace("e", 1)], "chat.composer", null), []);
});
