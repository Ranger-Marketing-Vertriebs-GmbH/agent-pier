// The parts of the owner's app that a mod may replace or wrap, and the version of each
// part's contract (its props). An override is written for one version; one written for
// another is skipped, never applied. No JSX here: the unit tests load this file in Node.

export const PARTS = Object.freeze({
  "chat.composer": Object.freeze({ version: 1 }),
});

/** The host's contract version of part `id`, or undefined for an unknown part. */
export const partVersion = (id) =>
  Object.hasOwn(PARTS, id) ? PARTS[id].version : undefined;

/**
 * What applies to one rendering of part `id` in `session` (`{ tool }` or null).
 * `items` is `registry.list("part")`: owner order, then registration order, so a later
 * replacement wins. Returns the winning `replace` (or null), the applying `wraps` in
 * order, the `skipped` items written for another version and the `shadowed`
 * replacements that applied but lost, as `{ item, by }`.
 */
export function resolvePart(items, id, session = null) {
  const version = partVersion(id);
  let replace = null;
  let wraps = [];
  let skipped = [];
  let applying = [];
  for (const item of items) {
    if (item.part !== id) continue;
    if (item.version !== version) {
      skipped.push(item);
      continue;
    }
    if (item.cli && !(session != null && item.cli.includes(session.tool))) continue;
    if (item.mode === "wrap") wraps.push(item);
    else if (item.mode === "replace") applying.push(item);
  }
  if (applying.length) replace = applying[applying.length - 1];
  const shadowed = applying.slice(0, -1).map((item) => ({ item, by: replace.modId }));
  return { replace, wraps, skipped, shadowed };
}

/**
 * The mods to name in the "needs an update" line of part `id` for `session`: one
 * `{ modId, modName, part }` per mod that has an override written for another version
 * of the part. An override with a CLI condition counts only for a session of that CLI.
 */
export function skippedMods(items, id, session = null) {
  const { skipped } = resolvePart(items, id, session);
  const mods = new Map();
  for (const item of skipped) {
    if (item.cli && !(session != null && item.cli.includes(session.tool))) continue;
    if (!mods.has(item.modId))
      mods.set(item.modId, {
        modId: item.modId,
        modName: item.modName || item.modId,
        part: id,
      });
  }
  return [...mods.values()];
}

const overlaps = (a, b) => !a || !b || a.some((id) => b.includes(id));

/**
 * The replacement that shadows `item` (a `replace` item of `items`, the owner-ordered
 * `registry.list("part")`): the last later replacement of the same part, written for
 * the host's version, whose CLI condition overlaps `item`'s (no condition overlaps
 * all). The last wins, so it is the one that is shown where `item` is not. Null when
 * `item` is no such replacement or nothing shadows it.
 */
export function conflictingReplace(items, item) {
  const version = partVersion(item.part);
  if (item.mode !== "replace" || item.version !== version) return null;
  const index = items.indexOf(item);
  if (index < 0) return null;
  return (
    items
      .slice(index + 1)
      .findLast(
        (other) =>
          other.mode === "replace" &&
          other.part === item.part &&
          other.version === version &&
          overlaps(item.cli, other.cli),
      ) ?? null
  );
}
