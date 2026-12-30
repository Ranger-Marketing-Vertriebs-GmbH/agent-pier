import { chatAttachmentCopy as copy } from "../../lib/i18n/de/chat.js";
import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs/promises";
import { realpathSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { removeTree } from "../../lib/remove-tree.js";
import { privateDirectory, privateFolder, problem } from "../../lib/storage.js";
import { inFolder } from "../assistants/project-open.js";
import { rasterType } from "./chat-images.js";
import { removeAttachmentTree } from "./chat-attachment-cleanup.js";

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
// Per-session storage guard, not the per-message cap: the composer enforces 8 per
// message. A session at the guard gives up its oldest attachments for new ones.
export const MAX_SESSION_ATTACHMENTS = 64;
const EXTENSIONS = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
});

export function accountAttachmentDirectory(dataDir, accountId) {
  return path.join(dataDir, "chat-attachments", accountId);
}
export function attachmentDirectory(dataDir, accountId, sessionId) {
  return path.join(accountAttachmentDirectory(dataDir, accountId), sessionId);
}

/**
 * Keeps a long-lived session attachable: removes the oldest entries until one more
 * fits under the guard. The CLI read those files when their message was sent.
 */
async function makeRoom(directory) {
  const names = await fs.readdir(directory).catch(() => []);
  if (names.length < MAX_SESSION_ATTACHMENTS) return;
  const entries = await Promise.all(
    names.map(async (name) => ({
      name,
      modified:
        (await fs.lstat(path.join(directory, name)).catch(() => null))?.mtimeMs ?? 0,
    })),
  );
  entries.sort((a, b) => a.modified - b.modified || a.name.localeCompare(b.name));
  for (const entry of entries.slice(0, names.length - MAX_SESSION_ATTACHMENTS + 1))
    // The session may write `directory`, not the account folder above it.
    await removeTree(
      path.dirname(directory),
      path.join(path.basename(directory), entry.name),
    );
}

/** Owns uploaded chat images: validation, generated names and per-session cleanup. */
export class ChatAttachments {
  constructor({ dataDir, sessions }) {
    this.directory = dataDir
      ? privateDirectory(path.join(dataDir, "chat-attachments"))
      : null;
    this.cleanupRoot = this.directory ? realpathSync(this.directory) : null;
    this.pending = new Map();
    this.sessions = sessions;
  }
  folder(id) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(id))
      throw problem(copy.invalidSession);
    return path.join(this.directory, id);
  }

  async serial(id, action) {
    const pending = (this.pending.get(id) || Promise.resolve())
      .catch(() => {})
      .then(action);
    this.pending.set(id, pending);
    try {
      return await pending;
    } finally {
      if (this.pending.get(id) === pending) this.pending.delete(id);
    }
  }

  save(id, name, body) {
    return this.serial(id, () => this.write(id, name, body));
  }

  async write(id, name, body) {
    const session = await this.sessions.get(id);
    const folder = session.attachments?.directory || this.folder(id);
    if (
      session.status !== "running" ||
      session.pipeline?.headless ||
      session.purpose === "login" ||
      session.tool === "shell"
    )
      throw problem(copy.unavailable, 409);
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 180 ||
      /[/\\\x00-\x1f\x7f]/.test(name) ||
      name === "." ||
      name === ".."
    )
      throw problem(copy.invalidName);
    if (!Buffer.isBuffer(body)) throw problem(copy.invalidBody);
    if (body.length > 10 * 1024 * 1024) throw problem(copy.tooLarge, 413);
    await makeRoom(folder);
    // The session may write `folder`: nothing is written through a link there.
    await fs.mkdir(path.dirname(folder), { recursive: true, mode: 0o700 });
    privateFolder(folder, () => problem(copy.unavailable, 409));
    const real = path.join(realpathSync(path.dirname(folder)), path.basename(folder));
    const own = `file-${randomBytes(6).toString("hex")}`;
    await inFolder(real, async (at) => fs.mkdir(await at(own), { mode: 0o700 }));
    try {
      await inFolder(path.join(real, own), async (at) =>
        fs.writeFile(await at(name), body, { flag: "wx", mode: 0o600 }),
      );
    } catch (error) {
      await removeTree(path.dirname(folder), path.join(path.basename(folder), own));
      throw error;
    }
    return { name, path: path.join(folder, own, name), size: body.length };
  }

  async directoryFor(id) {
    const session = await this.sessions.get(id);
    const directory = session.attachments?.directory;
    // A session started before this feature carries no grant; never fall back into the project.
    if (
      !directory ||
      session.status !== "running" ||
      session.pipeline?.headless ||
      session.purpose === "login" ||
      session.tool === "shell"
    )
      throw problem(serverMessages.chat.attachmentSessionUnavailable, 409);
    return directory;
  }
  store(id, payload) {
    return this.serial(id, () => this.storeImage(id, payload));
  }
  async storeImage(id, payload) {
    const directory = await this.directoryFor(id);
    if (
      !payload ||
      typeof payload.data !== "string" ||
      typeof payload.name !== "string" ||
      !payload.name.trim()
    )
      throw problem(serverMessages.chat.attachmentInvalidPayload);
    const body = Buffer.from(payload.data, "base64");
    if (!body.length) throw problem(serverMessages.chat.attachmentInvalidPayload);
    if (body.length > MAX_ATTACHMENT_BYTES)
      throw problem(serverMessages.chat.attachmentTooLarge, 413);
    const type = rasterType(body);
    if (!type) throw problem(serverMessages.chat.attachmentUnsupportedFormat, 415);
    // The client name is never a path component: the stored name is generated here.
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "");
    const file = path.join(
      directory,
      `${stamp}-${randomBytes(4).toString("hex")}.${EXTENSIONS[type]}`,
    );
    try {
      await makeRoom(directory);
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.writeFile(file, body, { mode: 0o600, flag: "wx" });
    } catch {
      throw problem(serverMessages.chat.attachmentWriteFailed, 500);
    }
    return { name: payload.name.slice(0, 200), path: file };
  }
  // For a caller that already removed the session record and so cannot look
  // the directory up by id (see sessions.js: the directory must be captured
  // before deletion is authorized, not after).
  discard(id, directory) {
    return this.serial(id, async () => {
      await this.discardDirectory(id, directory);
      if (this.directory) await this.discardDirectory(id, this.folder(id));
    });
  }
  async discardDirectory(id, directory) {
    if (!this.directory || typeof directory !== "string") return;
    // Only this session's legacy folder or account-scoped folder is owned here.
    const relative = path.relative(this.directory, directory);
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}(?:\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,79})?$/.test(
        relative,
      )
    )
      return;
    const parts = relative.split(path.sep);
    if (parts.at(-1) !== id) return;
    await removeAttachmentTree(this.cleanupRoot, parts);
  }
}
