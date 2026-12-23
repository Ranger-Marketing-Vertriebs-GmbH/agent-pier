// OpenClaw 2026.12.18 compacts a session into a context checkpoint (upstream
// docs/concepts/compaction.md): the model is asked, in the session's own request
// with one more user message or in a separate summary request, to "Write the
// context checkpoint for this session now." under nine fixed headings. A reply that
// lacks a heading is asked for once more and then counts as a failed compaction;
// nothing is compacted. The scripted model servers answer as a capable model does.
const marker = "Write the context checkpoint for this session now.";

/** The nine headings of a checkpoint, in OpenClaw's order. */
export const checkpointSections = [
  "Goal",
  "Pending asks",
  "In progress",
  "Next",
  "Done",
  "Decisions",
  "Constraints",
  "Exact identifiers",
  "Unverified",
];

/** Whether a model request (Chat Completions body) asks for a checkpoint. */
export const asksForCheckpoint = (body) => JSON.stringify(body ?? "").includes(marker);

/**
 * A checkpoint with every heading; `entries` gives a heading's lines (`{ Done: [...]
 * }`), every other one says `(none)`.
 */
export const checkpointReply = (entries = {}) =>
  checkpointSections
    .map((name) => [`## ${name}`, ...(entries[name] ?? ["(none)"])].join("\n"))
    .join("\n\n");
