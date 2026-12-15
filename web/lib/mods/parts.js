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
