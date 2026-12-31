import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { cliDriver } from "../clis/drivers.js";
import { isCodingCli } from "../clis/catalog.js";
import { openInside, stillNames } from "../assistants/project-open.js";
import { isTemporaryFolder, ownFolder } from "../sessions/session-own-folder.js";
import { PAGE_MESSAGES } from "./history-page-split.js";
import { truncateToolRow } from "./tool-text.js";

export const OUTPUT_TAIL = 256 * 1024;
const subagentReader = (tool) =>
  isCodingCli(tool) ? cliDriver(tool).history.readSubagent : undefined;
const READ_FLAGS = fs.constants.O_RDONLY | fs.constants.O_NONBLOCK;
const unknownTask = () => problem(serverMessages.chat.taskUnknown, 404);
const unavailable = () => problem(serverMessages.chat.taskTranscriptUnavailable, 409);

/**
 * The CLI's task file only where Claude Code keeps it for this very session:
 * <temp>/claude-<uid>/<project>/<provider session id>/tasks/<task id>.output. The session
 * id is the server's own, not the record's. The answer is the path below the root's real
 * one, for an open that refuses every link; null for any other file.
 */
function taskOutputPath(file, roots, uid, sessionId, taskId) {
  if (
    typeof file !== "string" ||
    uid === undefined ||
    typeof sessionId !== "string" ||
    !path.isAbsolute(file) ||
    path.normalize(file) !== file
  )
    return null;
  for (const { root, real } of roots) {
    const relative = path.relative(root, file);
    if (relative.startsWith("..") || path.isAbsolute(relative)) continue;
    const parts = relative.split(path.sep);
    if (
      parts.length === 5 &&
      parts[0] === `claude-${uid}` &&
      parts[1] &&
      parts[2] === sessionId &&
      parts[3] === "tasks" &&
      parts[4] === `${taskId}.output`
    )
      return path.join(real, relative);
  }
  return null;
}

/** Each root under both spellings the CLI may report (/tmp, /private/tmp). */
const bothSpellings = (root, real) => [
  { root, real },
  { root: real, real },
];

/**
 * The last bytes of the file at the real path `file`, from a character boundary; null
 * when it cannot be read. A session can change its folders at any time, so what counts is
 * the opened file: reached through no link, a plain file (a pipe does not hold the open),
 * and under this one name only, because a hard link may name any file of the user.
 */
async function readTail(file) {
  let handle;
  try {
    handle = await openInside(file, READ_FLAGS);
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || !(await stillNames(file, handle)))
      return null;
    const start = Math.max(0, info.size - OUTPUT_TAIL);
    const buffer = Buffer.alloc(info.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    let from = 0;
    while (start > 0 && from < bytesRead && (buffer[from] & 0xc0) === 0x80) from += 1;
    return {
      text: buffer.subarray(from, bytesRead).toString("utf8"),
      truncated: start > 0,
    };
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

/** Reads of the tasks a session's current observability lists, and nothing else. */
export class TaskReads {
  constructor({
    sessions,
    chat,
    history,
    // `native-sessions/`, where a sandboxed launch may keep its temporary files.
    sessionsRoot = null,
    tempRoots = [os.tmpdir(), "/tmp"],
    uid = process.getuid?.(),
  }) {
    this.sessions = sessions;
    this.chat = chat;
    this.history = history;
    this.sessionsRoot = sessionsRoot;
    this.tempRoots = tempRoots;
    this.uid = uid;
  }
  /** The temporary folders every session may use; the system's may sit behind a link. */
  async sharedRoots() {
    const roots = [this.tempRoots].flat();
    const real = await Promise.all(
      roots.map((root) => fs.realpath(root).catch(() => null)),
    );
    return roots.flatMap((root, at) => (real[at] ? bothSpellings(root, real[at]) : []));
  }
  /**
   * The temporary folder a sandboxed launch got in the session's own folder
   * (clis/claude/sandbox.js). Only AgentPier's folder is resolved: the session can
   * change what is below it, and a link there is refused by the open. The id chooses
   * among the folders that are there and is no part of a path itself.
   */
  async ownRoots(sessionId) {
    if (!this.sessionsRoot) return [];
    try {
      const real = await fs.realpath(this.sessionsRoot);
      const session = (await fs.readdir(real, { withFileTypes: true })).find(
        (entry) => entry.name === sessionId && entry.isDirectory(),
      );
      if (!session) return [];
      const folder = ownFolder(real, session.name);
      const named = ownFolder(this.sessionsRoot, session.name);
      return (await fs.readdir(folder, { withFileTypes: true }))
        .filter((entry) => entry.isDirectory() && isTemporaryFolder(entry.name))
        .flatMap(({ name }) =>
          bothSpellings(path.join(named, name), path.join(folder, name)),
        );
    } catch {
      return [];
    }
  }
  async listed(sessionId, key, taskId) {
    const state = await this.chat.read(sessionId);
    const entry = state?.observability?.[key]?.find((item) => item.id === taskId);
    if (!entry) throw unknownTask();
    return { state, entry };
  }
  async transcript(sessionId, taskId) {
    const { state, entry } = await this.listed(sessionId, "subagents", taskId);
    const session = await this.sessions.get(sessionId);
    const parent = state.providerSessionId;
    const read = subagentReader(session.tool);
    if (!read || typeof parent !== "string") throw unavailable();
    const content = await read(this.history, session, parent, taskId);
    const all = content.messages || [];
    return {
      messages: all.slice(-PAGE_MESSAGES).map((message) => {
        const { toolImages: _images, toolImagePath: _path, ...rest } = message;
        return truncateToolRow(rest).row;
      }),
      partial: content.partialWhileRunning === true && entry.status === "running",
      truncated: all.length > PAGE_MESSAGES,
    };
  }
  async output(sessionId, taskId) {
    const { state } = await this.listed(sessionId, "shells", taskId);
    const gone = { text: "", truncated: false, gone: true };
    const file = this.chat.shellOutputFile(sessionId, taskId);
    const real = taskOutputPath(
      file,
      [...(await this.sharedRoots()), ...(await this.ownRoots(sessionId))],
      this.uid,
      state.providerSessionId,
      taskId,
    );
    const tail = real && (await readTail(real));
    return tail ? { ...tail, gone: false } : gone;
  }
  /** What the browser may ask for per entry; no file is touched. */
  flags(session, kind, entry) {
    return kind === "shell"
      ? { hasOutput: Boolean(this.chat.shellOutputFile(session.id, entry.id)) }
      : { hasTranscript: Boolean(subagentReader(session.tool)) };
  }
}
