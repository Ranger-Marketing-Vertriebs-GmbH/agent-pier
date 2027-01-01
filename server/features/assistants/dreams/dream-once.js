/*
 * One nightly dream of one agent: its memory files read through the agent's files port,
 * backed up, consolidated by the agent's own model in one call outside any session
 * (sessions.reviewMemory), checked by its dream format's guard and written back over the
 * hashes read. Nothing of the memory reaches the log; only codes do.
 *
 * `format` is how the agent's runtime keeps memory (runtime-services.js dreamFormat):
 * - product: the runtime's name, for the log.
 * - files: the names of the files a dream may rewrite.
 * - size(text): a file's size as its limit counts it.
 * - refuse(files): a reason not to touch the files just read, or null (optional).
 * - plan({ files, chats, notes, budget }): the one call over the start state
 *   `{ [name]: text }`: `{ instructions, input, maxTokens, parse(text), guard(parsed) }`.
 *   `parse` answers `{ files, counts, summary }` or null when the answer does not hold
 *   together; `guard` answers `{ ok, reason, file, retry }`, `retry` being the input to
 *   ask once more with after a refusal it can explain to the model.
 */
const result = (format, outcome, reason = null, file = null, parsed = null) => ({
  outcome,
  reason,
  file,
  counts: parsed?.counts ?? null,
  chars: parsed
    ? Object.fromEntries(
        format.files.map((name) => [name, format.size(parsed.files[name])]),
      )
    : null,
  summary: parsed?.summary ?? "",
});

const expectation = (file) =>
  file.missing ? { expectedMissing: true } : { expectedHash: file.hash };

/**
 * Runs one dream: `{ outcome, reason, file, counts, chars, summary }`, `outcome` being
 * "applied", "discarded", "conflict" or "failed". `files` and `sessions` are the agent's
 * runtime sub-ports (agentFiles and sessions, agent-runtime.js), `agentId` its runtime
 * id, `chats` the recent chats (dream-chats.js), `notes` its recent day notes and
 * `budget` what the call may take, both only for a format that reads notes. `admit`
 * wraps the read phase and the write phase each, never the model call;
 * `backup(contents)` receives what was read (null for a missing file) before anything is
 * written. Never throws.
 */
export async function dreamOnce({
  format,
  files,
  sessions,
  agentId,
  chats,
  notes = [],
  budget,
  admit = (fn) => fn(),
  backup = () => {},
}) {
  let start;
  try {
    start = await admit(async () => {
      const read = {};
      for (const name of format.files)
        read[name] = (await files.get({ agentId, name })).file;
      await backup(
        Object.fromEntries(
          format.files.map((name) => [
            name,
            read[name].missing ? null : read[name].content,
          ]),
        ),
      );
      return read;
    });
  } catch (error) {
    return unavailable(format, "read", error);
  }
  const refused = format.refuse?.(start);
  if (refused) return result(format, "discarded", refused.reason, refused.file);
  // The start state the ids are numbered from, and the guard's `before`.
  const before = Object.fromEntries(
    format.files.map((name) => [name, start[name].missing ? "" : start[name].content]),
  );
  const plan = format.plan({ files: before, chats, notes, budget });
  let parsed;
  let verdict;
  try {
    let input = plan.input;
    // A broken answer is asked once more, and so is a refusal the model can mend.
    for (let asked = 0; asked < 2; asked++) {
      const answer = await sessions.reviewMemory({
        agentId,
        instructions: plan.instructions,
        input,
        maxTokens: plan.maxTokens,
      });
      const next = plan.parse(answer?.text);
      if (!next) continue;
      parsed = next;
      verdict = plan.guard(parsed);
      if (verdict.ok || !verdict.retry) break;
      input = verdict.retry;
    }
  } catch (error) {
    // The first answer's refusal says more than a second call that failed.
    if (!verdict) return unavailable(format, "model", error);
  }
  if (!parsed) return result(format, "failed", "unreadable");
  if (!verdict.ok)
    return result(format, "discarded", verdict.reason, verdict.file, parsed);
  try {
    return await admit(() => write(format, files, agentId, start, before, parsed));
  } catch (error) {
    return unavailable(format, "write", error);
  }
}

// Writes each changed file in order. When a later file fails, the earlier ones go
// back to their start content over the hash just written, so a night applies whole
// or not at all. A file the night created goes back as an empty file: the port has
// no delete, and both runtimes read an empty and a missing memory file the same way
// (Hermes: tools/memory_tool_store.py `_read_raw_checked` reads a missing file as "").
async function write(format, files, agentId, start, before, parsed) {
  const written = [];
  for (const name of format.files) {
    if (parsed.files[name] === before[name]) continue;
    try {
      const { file } = await files.set({
        agentId,
        name,
        content: parsed.files[name],
        ...expectation(start[name]),
      });
      written.push({ name, file });
    } catch (error) {
      await restore(format, files, agentId, written, before);
      if (error?.code === "CONFLICT")
        return result(format, "conflict", "changed", name, parsed);
      throw error;
    }
  }
  return result(format, "applied", null, null, parsed);
}

async function restore(format, files, agentId, written, before) {
  for (const { name, file } of written) {
    try {
      await files.set({ agentId, name, content: before[name], expectedHash: file.hash });
    } catch (error) {
      // Changed again meanwhile: the newer content stays.
      console.warn(
        `${format.product} dream could not restore a memory file:`,
        error?.code || "UNAVAILABLE",
      );
    }
  }
}

function unavailable(format, phase, error) {
  console.warn(
    `${format.product} dream failed (${phase}):`,
    error?.code || "UNAVAILABLE",
  );
  return result(format, "failed", "unavailable");
}
