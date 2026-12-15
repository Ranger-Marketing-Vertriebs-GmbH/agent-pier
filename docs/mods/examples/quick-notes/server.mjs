// Quick notes: the server part. It keeps the notes in storage key "notes" (newest
// first), answers the web part's routes and its live topic "notes", and offers the
// tool add_note to the owner's sessions. Every change is saved before it is applied
// in memory, and signals the topic so that open pages read the notes again.
import { randomBytes } from "node:crypto";
import { connect } from "./agentpier-mod.mjs";

const KEY = "notes";
const MAX_TEXT = 1000;
const MAX_NOTES = 200;

let notes = [];
let saving = Promise.resolve();
let resolveReady;
const ready = new Promise((resolve) => {
  resolveReady = resolve;
});

const failure = (status, message) => Object.assign(new Error(message), { status });

// Saves run one after another, and memory changes only once the save succeeded.
function change(next) {
  const run = saving.then(async () => {
    const list = next(notes);
    await host.storage.set(KEY, list);
    notes = list;
    // The note is saved either way: a failed signal only delays the open pages.
    await host.live
      .signal("notes")
      .catch((error) => console.error("Signalling the notes failed:", error));
    return list;
  });
  saving = run.catch(() => {});
  return run;
}

function newId(list) {
  for (;;) {
    const id = randomBytes(5).toString("hex");
    if (!list.some((note) => note.id === id)) return id;
  }
}

// The text of a note from untrusted input: the browser's body is not checked for us.
function textOf(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > MAX_TEXT)
    throw failure(400, `A note needs 1 to ${MAX_TEXT} characters.`);
  return text;
}

async function addNote(text) {
  await ready;
  let created;
  await change((list) => {
    if (list.length >= MAX_NOTES)
      throw failure(409, `There are already ${MAX_NOTES} notes; delete some first.`);
    created = { id: newId(list), text, createdAt: new Date().toISOString() };
    return [created, ...list];
  });
  return created;
}

const host = connect({
  tools: {
    // The session's input is already checked against the schema; trim it all the same.
    async add_note(input) {
      const { id } = await addNote(textOf(input.text));
      return { id };
    },
  },
  routes: {
    "GET /notes": async () => {
      await ready;
      return { notes };
    },
    "POST /notes": async ({ body }) => ({ note: await addNote(textOf(body?.text)) }),
    "DELETE /notes/:id": async ({ params }) => {
      await ready;
      await change((list) => {
        if (!list.some((note) => note.id === params.id))
          throw failure(404, "This note does not exist (any more).");
        return list.filter((note) => note.id !== params.id);
      });
      return { deleted: params.id };
    },
  },
  live: {
    async notes() {
      await ready;
      return { notes };
    },
  },
  async onStart() {
    let value;
    try {
      ({ value } = await host.storage.get(KEY));
    } catch (error) {
      // Running with no notes would save over the stored ones on the next change:
      // exit, and AgentPier restarts the mod after a pause.
      console.error("Cannot load the notes; exiting:", error);
      process.exit(1);
    }
    notes = Array.isArray(value) ? value : [];
    resolveReady();
  },
});
