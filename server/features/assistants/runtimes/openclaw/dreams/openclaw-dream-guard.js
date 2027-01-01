/*
 * The deterministic check on a night over an OpenClaw agent's MEMORY.md, before anything
 * is written. OpenClaw puts the file into every new session up to a limit and cuts the
 * middle out of a larger one (2026.12.26: `agents.defaults.bootstrapMaxChars`, which
 * AgentPier leaves at its default of 20,000 UTF-16 units of the text without trailing
 * white space), so a night never takes the file past it.
 */
export const injectedLimit = 20000;
/** The file's size as OpenClaw's limit counts it. */
export const memorySize = (text) => text.trimEnd().length;
/** The most the file may hold after the night: a file already larger may only shrink. */
export const sizeLimit = (before) => Math.max(injectedLimit, memorySize(before));
/** The most blocks one night may drop outright: a quarter, and one of a short file. */
export const dropLimit = (blocks) => Math.max(1, Math.floor(blocks / 4));
/** The least the file may hold after the night: half, with some room for a short one. */
export const leastSize = (before) => {
  const size = memorySize(before);
  return size - Math.max(200, Math.floor(size / 2));
};

/**
 * `{ ok: true }`, or `{ ok: false, reason, detail }` with the detail for the model.
 * `parsed` is the answer over `before` (openclaw-dream-answer.js parseAnswer).
 */
export function memoryGuard(before, parsed) {
  const after = parsed.files["MEMORY.md"];
  const { dropped } = parsed.counts["MEMORY.md"];
  const refuse = (reason, detail) => ({ ok: false, reason, file: "MEMORY.md", detail });
  if (parsed.blocks > 0 && parsed.left === 0)
    return refuse("tooMuchLost", "it would have emptied the file");
  if (dropped > dropLimit(parsed.blocks))
    return refuse(
      "tooMuchLost",
      `it drops ${dropped} blocks and at most ${dropLimit(parsed.blocks)} may go in one night`,
    );
  if (memorySize(after) < leastSize(before))
    return refuse(
      "tooMuchLost",
      `the file would shrink from ${memorySize(before)} to ${memorySize(after)} ` +
        "characters, which loses too much in one night",
    );
  if (memorySize(after) > sizeLimit(before))
    return refuse(
      "tooLarge",
      `the file would have ${memorySize(after)} characters and may have at most ` +
        `${sizeLimit(before)}; merge or shorten more, or add less`,
    );
  return { ok: true };
}
