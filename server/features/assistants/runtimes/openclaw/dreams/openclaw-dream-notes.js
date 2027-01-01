import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { withinBudget } from "../../../dreams/dream-chats.js";
import { openInside } from "../../../project-open.js";

/*
 * The day notes an OpenClaw agent's nightly dream reads: the agent writes what happened
 * to `memory/YYYY-MM-DD.md` (or `memory/YYYY-MM-DD-<topic>.md`) in its workspace, and a
 * lasting fact often stands only there. Read only, never changed or deleted. Only files
 * directly below `memory/`: not a task member's copy of its lead's memory
 * (`memory/lead/`), not what OpenClaw's own dreaming left (`memory/dreaming/`,
 * `memory/.dreams/`).
 */
const dayNote = /^\d{4}-\d{2}-\d{2}(?:[-_.][\w.-]*)?\.md$/;
// A note is asked again whenever it changed, so what is asked is its newest part.
const share = 0.5;

const directory = async (folder) => {
  try {
    return (await fs.lstat(folder)).isDirectory();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
};

// The last `limit` characters of the note, `cut` when it holds more; null once gone.
async function newestPart(file, limit) {
  let handle;
  try {
    handle = await openInside(file, constants.O_RDONLY);
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    // A character takes at most four bytes.
    const length = Math.min(stat.size, limit * 4);
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, stat.size - length);
    let start = 0;
    if (length < stat.size) while ((buffer[start] & 0xc0) === 0x80) start++;
    const characters = [...buffer.subarray(start, bytesRead).toString("utf8")];
    return {
      text: characters.slice(-limit).join(""),
      cut: length < stat.size || characters.length > limit,
    };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  } finally {
    await handle?.close();
  }
}

/**
 * The agent's day notes changed after `since` (ms), below its workspace `root`:
 * `{ notes: [{ name, text, cut }], until }`, oldest change first. Together they stay
 * within `budget` characters, each with at most half of it; what did not fit is read
 * the next night, as `until` is the change time of the newest note that went in (null
 * with none, never later than `now`).
 */
export async function dayNotes({ root, since, budget, now = Date.now() }) {
  const none = { notes: [], until: null };
  const folder = path.join(root, "memory");
  // A link in place of either would read notes from outside the workspace.
  if (!(await directory(root)) || !(await directory(folder))) return none;
  const real = await fs.realpath(folder);
  const limit = Math.max(1, Math.floor(budget * share));
  const changed = [];
  for (const entry of await fs.readdir(real, { withFileTypes: true })) {
    if (!entry.isFile() || !dayNote.test(entry.name)) continue;
    try {
      const at = (await fs.lstat(path.join(real, entry.name))).mtimeMs;
      if (at > since) changed.push({ name: entry.name, at });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  changed.sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
  const read = [];
  for (const { name, at } of changed) {
    // The rest cannot fit any more: one note beyond the budget tells where to cut.
    if (read.reduce((sum, note) => sum + note.size, 0) > budget) break;
    const part = await newestPart(path.join(real, name), limit);
    if (part) read.push({ name: `memory/${name}`, at, size: part.text.length, ...part });
  }
  const end = withinBudget(read, budget - limit);
  const notes = read.slice(0, end).filter(({ text }) => text.trim());
  return {
    notes: notes.map(({ name, text, cut }) => ({ name, text, cut })),
    until: end ? Math.min(read[end - 1].at, now) : null,
  };
}
