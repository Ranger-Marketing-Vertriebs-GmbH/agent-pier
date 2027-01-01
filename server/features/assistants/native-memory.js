import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { memoryEnabled } from "./native-capabilities.js";
import { assistantProblem, textValue } from "./assistant-validation.js";
import { leadMirrorDir } from "./member-memory.js";
import { openInside } from "./project-open.js";
import { memoryFor, runtimeFor, traitOf } from "./runtimes/runtime-for.js";
import { diaryListing, diaryName, diaryNote } from "./dreams/dream-store.js";
const names = new Set(["MEMORY.md", "USER.md"]);
const projectFile = (file, name) => ({
  name,
  content: typeof file?.content === "string" ? file.content : "",
  missing: file?.missing === true,
  hash: /^[a-f0-9]{64}$/i.test(file?.hash || "") ? file.hash : null,
});
// OpenClaw indexes MEMORY.md, USER.md and Markdown files recursively under
// memory/. The two root files are edited through the Gateway; notes under memory/
// are the agent's own working layer, read and rewritten in its workspace.
const noteName = /^memory\/(?:[A-Za-z0-9][\w.-]*\/){0,3}[A-Za-z0-9][\w.-]*\.md$/;
// The dream diary (dreams/dream-store.js) is read-only and one item, `DREAMS.md`. An
// OpenClaw agent may still have the file OpenClaw wrote under that name in its workspace:
// its text follows AgentPier's own entries. A Hermes agent never had one, so a file of
// that name in its workspace is never listed or read.
// Dreaming's raw corpus; it is never listed, read or searched.
export const corpusFolder = /(^|\/)memory\/\.dreams(\/|$)/;
// Notes the owner may rewrite: not the diary, the lead's mirrored copy or the corpus.
export const editableNote = (name) =>
  typeof name === "string" &&
  noteName.test(name) &&
  !name.split("/").includes("..") &&
  !name.startsWith(`${leadMirrorDir}/`) &&
  !corpusFolder.test(name);
// The memory view lists notes newest first in pages of `pageSize` (AGENTPIER-234:
// dreaming adds three a night). A folder is read up to `maxNotes` notes, a bound on
// the work of one listing; notes beyond it stay out of the view, not out of memory.
const pageSize = 200,
  maxNotes = 10000,
  maxNoteBytes = 262144;
/** A page offset from a query string: a whole number, else NaN (refused as invalid). */
export function memoryOffset(value) {
  if (value === undefined) return 0;
  return typeof value === "string" && /^\d{1,6}$/.test(value) ? Number(value) : NaN;
}
// The workspace and its memory/ folder must be real directories: a symbolic link
// in their place would list or read notes from outside the agent's workspace.
async function assertRealDirectories(root, notes = true) {
  for (const dir of notes ? [root, path.join(root, "memory")] : [root])
    if (!(await fs.lstat(dir)).isDirectory()) throw Error("link");
}
/**
 * The newest part of a Dream diary larger than the read limit. OpenClaw appends each
 * night's entry at the end of the diary section (entries are separated by `---`
 * lines), so the last `maxNoteBytes` are read and start at the first entry within
 * them, else after the first line break: both are ASCII, so the text never starts
 * inside a character.
 */
async function diaryTail(handle, size) {
  const buffer = Buffer.alloc(maxNoteBytes);
  const { bytesRead } = await handle.read(buffer, 0, maxNoteBytes, size - maxNoteBytes);
  const tail = buffer.subarray(0, bytesRead);
  const entry = tail.indexOf("\n---\n");
  let start = entry >= 0 ? entry + 1 : tail.indexOf("\n") + 1;
  // No line break at all: skip a split character's continuation bytes.
  while (start < tail.length && (tail[start] & 0xc0) === 0x80) start++;
  return tail.subarray(start).toString("utf8");
}
export class NativeMemory {
  constructor(assistants, { workspaces } = {}) {
    this.assistants = assistants;
    this.workspaces = workspaces;
  }
  // An agent whose memory is separated entries (Hermes, its memory tool) keeps it in
  // MEMORY.md and USER.md only: a note under its workspace's memory/ is no day note,
  // so it is never rewritten or deleted as one.
  dayNotes(id) {
    const agent = this.assistants.store.getAssistant(id);
    return traitOf(agent, "agentFiles", "memoryFormat") !== "entries";
  }
  // The store of AgentPier's own dreams (DreamingBackups sets it), if any.
  get dreamStore() {
    return this.assistants.agentDreams?.store;
  }
  root(id) {
    const agent = this.assistants.store.getAssistant(id);
    if (!memoryEnabled(agent)) throw assistantProblem("invalid", 403);
    const workspaces = this.workspaces ?? this.assistants.config?.workspaces;
    if (!workspaces) throw assistantProblem("unavailable", 503);
    return path.join(workspaces, agent.id);
  }
  // Notes under memory/ are read from disk, yet they follow the same admission
  // gate as the root notes: no reads while agents are closed, recovering or in
  // maintenance, when a restore or update may be replacing the workspace.
  // `offset` pages through the notes (`nextOffset` is the next page's, null on the
  // last); the Dream Diary heads the first page.
  files(id, { offset = 0 } = {}) {
    return this.assistants.admit(() => this.listNotes(id, offset));
  }
  async listNotes(id, offset = 0) {
    if (!Number.isInteger(offset) || offset < 0 || offset > maxNotes)
      throw assistantProblem("invalid");
    const root = this.root(id),
      files = [];
    const page = (notes = []) => {
      // Newest first; notes of the same instant by name, so pages never overlap.
      notes.sort(
        (a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || (a.name < b.name ? -1 : 1),
      );
      const next = offset + pageSize;
      return {
        files: [...(offset ? [] : files), ...notes.slice(offset, next)],
        total: notes.length,
        nextOffset: next < notes.length ? next : null,
      };
    };
    const addDiary = (own = null) => {
      const diary = diaryListing(this.dreamStore, id, own);
      if (diary) files.push(diary);
    };
    if (!this.dayNotes(id)) addDiary();
    else {
      try {
        await assertRealDirectories(root, false);
        const stat = await fs.lstat(path.join(root, diaryName));
        addDiary(
          stat.isFile()
            ? { size: stat.size, modifiedAt: stat.mtime.toISOString() }
            : null,
        );
      } catch (error) {
        addDiary();
        if (error.code !== "ENOENT") return page();
      }
    }
    try {
      await assertRealDirectories(root);
    } catch {
      return page();
    }
    const notes = [];
    const walk = async (dir, depth) => {
      let entries;
      try {
        entries = await fs.readdir(path.join(root, dir), { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (notes.length >= maxNotes) return;
        const name = `${dir}/${entry.name}`;
        // Symbolic links are skipped: a note never leaves the agent's workspace.
        // A task member's copy of its lead's memory is not its own (member-memory.js).
        if (name === leadMirrorDir) continue;
        if (entry.isDirectory() && depth < 3) await walk(name, depth + 1);
        else if (entry.isFile() && noteName.test(name)) {
          const stat = await fs.lstat(path.join(root, name));
          notes.push({ name, size: stat.size, modifiedAt: stat.mtime.toISOString() });
        }
      }
    };
    await walk("memory", 0);
    return page(notes);
  }
  async readNote(id, name) {
    if (name !== diaryName) return this.readFile(id, name);
    this.root(id);
    let own = null;
    let failed = assistantProblem("notFound", 404);
    if (this.dayNotes(id))
      try {
        own = await this.readFile(id, name);
      } catch (error) {
        failed = error;
      }
    const note = diaryNote(this.dreamStore, id, own) ?? own;
    if (!note) throw failed;
    return note;
  }
  // A note under memory/ or OpenClaw's own diary, as its file holds it.
  async readFile(id, name) {
    const diary = name === diaryName;
    if (!diary && (!noteName.test(name) || name.split("/").includes("..")))
      throw assistantProblem("invalid");
    const root = this.root(id),
      file = path.join(root, name);
    let handle;
    try {
      // Every component must be a real directory or file inside the workspace.
      await assertRealDirectories(root, !diary);
      const real = await fs.realpath(file);
      if (real !== path.join(await fs.realpath(root), name)) throw Error("link");
      // The open follows no link on the way (openInside), so a folder swapped for
      // one after the checks above is refused; the opened handle is checked itself,
      // so a swap cannot substitute an oversized file either.
      handle = await openInside(real, constants.O_RDONLY);
      const stat = await handle.stat();
      if (!stat.isFile() || (stat.size > maxNoteBytes && !diary)) throw Error("size");
      // A diary past the limit shows its newest part: the size says how much is cut.
      const truncated = stat.size > maxNoteBytes;
      const content = truncated
        ? await diaryTail(handle, stat.size)
        : await handle.readFile("utf8");
      return {
        name,
        content,
        missing: false,
        readOnly: true,
        // A day note can be rewritten from the memory page (writeNote); the diary
        // and the lead's mirrored notes cannot.
        ...(editableNote(name) && this.dayNotes(id) ? { editable: true } : {}),
        hash: createHash("sha256").update(content).digest("hex"),
        ...(truncated ? { truncated: true, size: stat.size } : {}),
      };
    } catch (error) {
      if (error.code === "ENOENT") throw assistantProblem("notFound", 404);
      throw assistantProblem("invalid");
    } finally {
      await handle?.close();
    }
  }
  /**
   * Deletes one note under memory/ (the owner reviews shared memory, users delete
   * their own agents' notes): 400 for MEMORY.md, USER.md or any other path, 404
   * when the note does not exist. Links are never followed.
   */
  // `owner` refuses what writeNote refuses (the lead's mirror, the corpus).
  remove(id, name, { owner = false } = {}) {
    return this.assistants.admit(async () => {
      if (
        typeof name !== "string" ||
        !noteName.test(name) ||
        name.split("/").includes("..") ||
        (owner && (!editableNote(name) || !this.dayNotes(id)))
      )
        throw assistantProblem("invalid");
      const root = this.root(id),
        file = path.join(root, name);
      try {
        await assertRealDirectories(root);
        const real = await fs.realpath(file);
        if (real !== path.join(await fs.realpath(root), name)) throw Error("link");
        if (!(await fs.lstat(real)).isFile()) throw Error("type");
        await fs.unlink(real);
      } catch (error) {
        if (error.code === "ENOENT") throw assistantProblem("notFound", 404);
        throw assistantProblem("invalid");
      }
      this.assistants.changed();
    });
  }
  /**
   * Rewrites one note under memory/ (the owner edits day notes on the memory page):
   * 400 for any other name (MEMORY.md, USER.md, the diary, the lead's mirror, the
   * corpus), 409 when the note is gone or its content no longer has `expectedHash`.
   * The file is replaced atomically (temp file and rename); links are never followed.
   */
  writeNote(id, input) {
    return this.assistants.admit(() => this.writeNoteNow(id, input));
  }
  // The same write for a caller that already holds the service's admission.
  async writeNoteNow(id, input) {
    if (
      !input ||
      Object.keys(input).some((k) => !["name", "content", "expectedHash"].includes(k)) ||
      !editableNote(input.name) ||
      !/^[a-f0-9]{64}$/i.test(input.expectedHash || "") ||
      !this.dayNotes(id)
    )
      throw assistantProblem("invalid");
    // The read limit applies in bytes, so every note that opens can be saved.
    if (
      typeof input.content !== "string" ||
      input.content.includes("\0") ||
      Buffer.byteLength(input.content) > maxNoteBytes
    )
      throw assistantProblem("invalid");
    const { name, content } = input;
    const root = this.root(id),
      file = path.join(root, name);
    let real;
    try {
      await assertRealDirectories(root);
      real = await fs.realpath(file);
      if (real !== path.join(await fs.realpath(root), name)) throw Error("link");
    } catch (error) {
      if (error.code === "ENOENT") throw assistantProblem("conflict", 409);
      throw assistantProblem("invalid");
    }
    let handle, mode;
    try {
      handle = await openInside(real, constants.O_RDONLY);
      const stat = await handle.stat();
      mode = stat.mode & 0o777;
      if (!stat.isFile() || stat.size > maxNoteBytes) throw Error("size");
      const current = await handle.readFile("utf8");
      if (
        createHash("sha256").update(current).digest("hex") !==
        input.expectedHash.toLowerCase()
      )
        throw assistantProblem("conflict", 409);
    } catch (error) {
      if (error.status) throw error;
      if (error.code === "ENOENT") throw assistantProblem("conflict", 409);
      throw assistantProblem("invalid");
    } finally {
      await handle?.close();
    }
    const temp = `${real}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.writeFile(temp, content, { flag: "wx", mode });
      await fs.chmod(temp, mode);
      await fs.rename(temp, real);
    } catch {
      await fs.rm(temp, { force: true });
      throw assistantProblem("unavailable", 503);
    }
    this.assistants.changed();
    return { name, hash: createHash("sha256").update(content).digest("hex") };
  }
  async prepare(id) {
    const a = this.assistants;
    const agent = a.store.getAssistant(id);
    if (!memoryEnabled(agent)) throw assistantProblem("invalid", 403);
    a.requireReady(agent);
    await a.config.apply(id);
    return agent;
  }
  // A call of the agentFiles sub-port (runtime-for.js) with its failure translated;
  // a Hermes agent's memory file over Hermes's own limit is refused with it.
  async call(agent, method, input) {
    try {
      return await runtimeFor(agent, this.assistants.runtime).agentFiles[method](input);
    } catch (error) {
      if (error.code === "TOO_LARGE")
        throw assistantProblem("memoryTooLarge", 413, input.name, error.limit);
      throw assistantProblem(
        error.code === "CONFLICT" ? "conflict" : "unavailable",
        error.code === "CONFLICT" ? 409 : 503,
      );
    }
  }
  read(id, name) {
    if (typeof name === "string" && (name.startsWith("memory/") || name === diaryName))
      return this.assistants.admit(() => this.readNote(id, name));
    return this.assistants.admit(async () => {
      if (!names.has(name)) throw assistantProblem("invalid");
      const agent = await this.prepare(id);
      const result = await this.call(agent, "get", {
        agentId: agent.runtimeAgentId,
        name,
      });
      const file = projectFile(result.file, name);
      // A file with a character limit (agentFiles.memory) says it.
      const limit = memoryFor(agent).limit(name);
      return limit === null ? file : { ...file, limit };
    });
  }
  // One save path for every note the memory page edits: a root note through the
  // runtime, a day note under memory/ to the workspace (writeNote).
  write(id, input) {
    if (typeof input?.name === "string" && input.name.startsWith("memory/"))
      return this.writeNote(id, input);
    return this.assistants.admit(async () => {
      if (
        !input ||
        Object.keys(input).some(
          (k) => !["name", "content", "expectedHash", "expectedMissing"].includes(k),
        ) ||
        !names.has(input.name)
      )
        throw assistantProblem("invalid");
      textValue(input.content, 65536, true);
      const hash = /^[a-f0-9]{64}$/i.test(input.expectedHash || "");
      if (
        hash === (input.expectedMissing === true) ||
        (!hash && "expectedHash" in input) ||
        ("expectedMissing" in input && input.expectedMissing !== true)
      )
        throw assistantProblem("invalid");
      const agent = await this.prepare(id);
      const result = await this.call(agent, "set", {
        agentId: agent.runtimeAgentId,
        ...input,
      });
      this.assistants.changed();
      return projectFile(result.file, input.name);
    });
  }
  search(id, query) {
    return this.assistants.admit(async () => {
      textValue(query, 1000);
      const agent = await this.prepare(id);
      const result = await this.call(agent, "searchMemory", {
        agentId: agent.runtimeAgentId,
        query,
        maxResults: 12,
      });
      const details = result.output?.details;
      // Whether embeddings answered tells the owner's semantic memory search.
      this.assistants.memorySearched?.(agent, details);
      if (!result.ok || !Array.isArray(details?.results))
        throw assistantProblem("unavailable", 503);
      return {
        results: details.results
          .slice(0, 12)
          .filter(
            (r) =>
              typeof r.path === "string" &&
              !r.path.startsWith("/") &&
              !r.path.includes("..") &&
              !corpusFolder.test(path.posix.normalize(r.path.replaceAll("\\", "/"))),
          )
          .map((r) => ({
            path: r.path.slice(0, 256),
            snippet: String(r.snippet || "").slice(0, 4000),
            startLine: r.startLine,
            endLine: r.endLine,
          })),
      };
    });
  }
}
