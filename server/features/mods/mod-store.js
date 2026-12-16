import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { privateDirectory, problem, readJSON, writePrivate } from "../../lib/storage.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { manifestWidening, parseManifest, reservedIdIssue } from "./mod-manifest.js";

export const MAX_DRAFT_FILES = 200;
export const MAX_DRAFT_BYTES = 5 * 1024 * 1024;
export const MAX_LOG_BYTES = 1024 * 1024;
/** Mod records, installed or waiting for approval; a new id beyond them is refused. */
export const MAX_MODS = 50;
const LOG_FLUSH_MS = 250;
const LOG_BUFFER_BYTES = 64 * 1024;
const MAX_DEPTH = 16;
const MANIFEST_FILE = "mod.json";
const ID = /^[a-z][a-z0-9-]{1,30}$/;
const REVISION = /^[0-9a-f]{16}$/;

const text = () => serverMessages.mods;
const fail = (code, status, message) => Object.assign(problem(message, status), { code });
const refused = (message) => fail("MOD_DRAFT_REFUSED", 400, text().draftRefused(message));
const unknown = (id) => fail("MOD_UNKNOWN", 404, text().modUnknown(id));
const overLimit = () => fail("MOD_LIMIT", 409, text().modLimit(MAX_MODS));
const unknownRevision = () => fail("MOD_REVISION_UNKNOWN", 404, text().revisionUnknown);

function checkId(id) {
  if (typeof id !== "string" || !ID.test(id)) throw unknown(String(id));
  return id;
}
function checkRevision(revision) {
  if (typeof revision !== "string" || !REVISION.test(revision)) throw unknownRevision();
  return revision;
}

const isStringList = (value) =>
  Array.isArray(value) && value.every((item) => typeof item === "string" && item);
const FIELDS = {
  enabled: (v) => typeof v === "boolean",
  developmentMode: (v) => typeof v === "boolean",
  order: (v) => Number.isSafeInteger(v) && v >= 0,
  appliesTo: (v) => v === null || v === "all" || (isStringList(v) && v.length > 0),
  projectIds: (v) => v === "all" || isStringList(v),
  startLimitPerHour: (v) => Number.isSafeInteger(v) && v >= 0 && v <= 10000,
};

function insideDir(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Reads a draft folder into memory, refusing anything unsafe while walking: symlinks,
 * special files, too many files or bytes, too deep a tree. Returns `Map(relPath -> Buffer)`.
 */
function readDraft(sourceDir, rootDir) {
  let root, source;
  try {
    root = fs.realpathSync(rootDir);
    source = fs.realpathSync(sourceDir);
  } catch {
    throw refused("folder not found");
  }
  if (!insideDir(root, source)) throw refused("folder is outside the allowed root");
  if (fs.lstatSync(path.resolve(sourceDir)).isSymbolicLink())
    throw refused("symbolic links are not allowed");
  const files = new Map();
  let bytes = 0;
  const walk = (dir, prefix, depth) => {
    if (depth > MAX_DEPTH) throw refused("folders are nested too deeply");
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw refused(`symbolic link: ${rel}`);
      if (stat.isDirectory()) walk(full, rel, depth + 1);
      else if (stat.isFile()) {
        if (files.size >= MAX_DRAFT_FILES) throw refused("too many files");
        bytes += stat.size;
        if (bytes > MAX_DRAFT_BYTES) throw refused("too large");
        files.set(rel, readRegular(full, rel));
      } else throw refused(`not a regular file: ${rel}`);
    }
  };
  walk(source, "", 0);
  if (!files.has(MANIFEST_FILE)) throw refused(`${MANIFEST_FILE} is missing`);
  return files;
}

/** Opens without following a link and checks the opened handle, not the path. */
function readRegular(full, rel) {
  let fd;
  try {
    fd = fs.openSync(full, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    if (!fs.fstatSync(fd).isFile()) throw refused(`not a regular file: ${rel}`);
    return fs.readFileSync(fd);
  } catch (error) {
    if (error.code === "MOD_DRAFT_REFUSED") throw error;
    throw refused(`cannot read ${rel}`);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function revisionOf(files) {
  const hash = createHash("sha256");
  for (const rel of [...files.keys()].sort()) {
    const content = files.get(rel);
    hash.update(`${rel}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex").slice(0, 16);
}

/** Relative path -> content hash of an installed revision folder (written by us). */
function hashFolder(dir) {
  const result = new Map();
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(current, entry.name), rel);
      else if (entry.isFile())
        result.set(
          rel,
          createHash("sha256")
            .update(fs.readFileSync(path.join(current, entry.name)))
            .digest("hex"),
        );
    }
  };
  walk(dir, "");
  return result;
}

function changedFiles(before, files) {
  const after = new Map(
    [...files].map(([rel, content]) => [
      rel,
      createHash("sha256").update(content).digest("hex"),
    ]),
  );
  const lines = [];
  for (const [rel, hash] of after) {
    if (!before.has(rel)) lines.push(`added: ${rel}`);
    else if (before.get(rel) !== hash) lines.push(`changed: ${rel}`);
  }
  for (const rel of before.keys()) if (!after.has(rel)) lines.push(`removed: ${rel}`);
  return lines.sort((a, b) =>
    a.slice(a.indexOf(": ") + 2).localeCompare(b.slice(b.indexOf(": ") + 2)),
  );
}

/**
 * Mods on disk, kept by revision: `index.json`, `installed/<id>/<revision>/`,
 * `storage/<id>/` and `logs/<id>.log` under `<dataDir>/mods/`. Revisions are named by
 * content, so the same draft always maps to the same folder. The active and the
 * previous revision are kept; everything older is deleted.
 */
export class ModStore {
  #logBuffers = new Map(); // mod id -> { lines, bytes, timer }

  constructor({ dataDir, onChange = () => {} }) {
    this.dir = path.join(dataDir, "mods");
    this.indexFile = path.join(this.dir, "index.json");
    this.onChange = onChange;
  }

  #read() {
    const unreadable = () => fail("MOD_INDEX_UNREADABLE", 500, text().indexUnreadable);
    let saved;
    try {
      saved = readJSON(this.indexFile, undefined);
    } catch {
      throw unreadable();
    }
    if (saved === undefined) return { version: 1, mods: {} };
    if (
      !saved ||
      typeof saved.mods !== "object" ||
      !saved.mods ||
      Array.isArray(saved.mods)
    )
      throw unreadable();
    return { version: 1, mods: saved.mods };
  }
  #write(index) {
    writePrivate(this.indexFile, index);
    this.onChange();
  }

  list() {
    return Object.values(this.#read().mods).sort(
      (a, b) => a.order - b.order || a.id.localeCompare(b.id),
    );
  }
  get(id) {
    const record = this.#read().mods[checkId(id)];
    if (!record) throw unknown(id);
    return record;
  }

  revisionDir(id, revision) {
    return path.join(this.dir, "installed", checkId(id), checkRevision(revision));
  }
  storageDir(id) {
    return path.join(this.dir, "storage", checkId(id));
  }
  #logFile(id) {
    return path.join(this.dir, "logs", `${checkId(id)}.log`);
  }

  /**
   * Copies a draft into a new revision folder and reports what it changes against the
   * active revision. Does not touch `index.json`: the caller chooses `setPending` or
   * `activate`.
   */
  async intake({ sourceDir, rootDir }) {
    const files = readDraft(sourceDir, rootDir);
    let manifest;
    try {
      manifest = parseManifest(JSON.parse(files.get(MANIFEST_FILE).toString("utf8")));
    } catch (error) {
      if (error.code === "MOD_MANIFEST_INVALID") throw error;
      // Issues stay English, like the schema issues of parseManifest.
      const issue = "not valid JSON";
      throw Object.assign(problem(text().manifestInvalid(issue), 400), {
        code: "MOD_MANIFEST_INVALID",
        issues: [issue],
      });
    }
    const revision = revisionOf(files);
    const modDir = path.join(this.dir, "installed", manifest.id);
    const target = path.join(modDir, revision);
    const { mods } = this.#read();
    const record = mods[manifest.id];
    const reserved = !record && reservedIdIssue(manifest.id);
    if (reserved)
      throw Object.assign(problem(text().manifestInvalid(reserved), 400), {
        code: "MOD_MANIFEST_INVALID",
        issues: [reserved],
      });
    // Checked before any file is written: a new mod beyond the limit takes no space.
    if (!record && Object.keys(mods).length >= MAX_MODS) throw overLimit();
    const active = record?.revision;
    const activeManifest = active ? this.#manifestOf(manifest.id, active) : null;
    const before = active ? hashFolder(this.revisionDir(manifest.id, active)) : new Map();
    if (!fs.existsSync(target)) {
      privateDirectory(modDir);
      const temp = fs.mkdtempSync(path.join(modDir, ".incoming-"));
      try {
        for (const [rel, content] of files) {
          const file = path.join(temp, ...rel.split("/"));
          privateDirectory(path.dirname(file));
          fs.writeFileSync(file, content, { mode: 0o600 });
        }
        fs.renameSync(temp, target);
      } catch (error) {
        fs.rmSync(temp, { recursive: true, force: true });
        throw error;
      }
    }
    return {
      id: manifest.id,
      revision,
      manifest,
      widening: manifestWidening(activeManifest, manifest),
      changedFiles: changedFiles(before, files),
    };
  }

  #manifestOf(id, revision) {
    const file = path.join(this.revisionDir(id, revision), MANIFEST_FILE);
    try {
      return parseManifest(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch {
      throw unknownRevision();
    }
  }

  #prune(id, keep) {
    const modDir = path.join(this.dir, "installed", id);
    let names = [];
    try {
      names = fs.readdirSync(modDir);
    } catch {
      return;
    }
    for (const name of names)
      if (!keep.includes(name))
        fs.rmSync(path.join(modDir, name), { recursive: true, force: true });
  }

  setPending(id, pending) {
    checkId(id);
    const index = this.#read();
    let record = index.mods[id];
    const now = new Date().toISOString();
    if (!record) {
      if (!pending) throw unknown(id);
      if (Object.keys(index.mods).length >= MAX_MODS) throw overLimit();
      const order = Object.values(index.mods).reduce(
        (n, m) => Math.max(n, m.order + 1),
        0,
      );
      record = index.mods[id] = {
        id,
        manifest: pending.manifest,
        revision: null,
        previousRevision: null,
        enabled: false,
        developmentMode: false,
        order,
        appliesTo: null,
        projectIds: "all",
        startLimitPerHour: 6,
        pending: null,
        installedAt: now,
        updatedAt: now,
      };
    }
    const old = record.pending?.revision;
    record.pending = pending
      ? {
          revision: checkRevision(pending.revision),
          manifest: pending.manifest,
          widening: pending.widening,
          changedFiles: pending.changedFiles,
          sessionId: pending.sessionId,
          createdAt: pending.createdAt,
        }
      : null;
    record.updatedAt = now;
    this.#write(index);
    if (
      old &&
      old !== record.pending?.revision &&
      old !== record.revision &&
      old !== record.previousRevision
    )
      fs.rmSync(this.revisionDir(id, old), { recursive: true, force: true });
    return record;
  }

  /** `submittedBy`: the session that submitted the revision, when known. */
  activate(id, revision, { submittedBy = null } = {}) {
    checkId(id);
    checkRevision(revision);
    const index = this.#read();
    const record = index.mods[id];
    if (!record) throw unknown(id);
    const manifest = this.#manifestOf(id, revision);
    if (record.revision !== revision) {
      record.previousRevision = record.revision;
      record.revision = revision;
      record.submittedBy = submittedBy;
    }
    record.manifest = manifest;
    record.pending = null;
    record.updatedAt = new Date().toISOString();
    this.#write(index);
    this.#prune(id, [record.revision, record.previousRevision].filter(Boolean));
    return record;
  }

  rollback(id) {
    checkId(id);
    const index = this.#read();
    const record = index.mods[id];
    if (!record) throw unknown(id);
    if (!record.previousRevision || !record.revision)
      throw fail("MOD_NO_PREVIOUS", 409, text().noPrevious);
    const manifest = this.#manifestOf(id, record.previousRevision);
    [record.revision, record.previousRevision] = [
      record.previousRevision,
      record.revision,
    ];
    record.manifest = manifest;
    // Who submitted the revision rolled back to is not kept.
    record.submittedBy = null;
    record.updatedAt = new Date().toISOString();
    this.#write(index);
    return record;
  }

  patch(id, fields) {
    checkId(id);
    const index = this.#read();
    const record = index.mods[id];
    if (!record) throw unknown(id);
    if (!fields || typeof fields !== "object" || Array.isArray(fields))
      throw fail("MOD_FIELD_INVALID", 400, text().settingsInvalid);
    for (const [key, value] of Object.entries(fields))
      if (!Object.hasOwn(FIELDS, key) || !FIELDS[key](value))
        throw fail("MOD_FIELD_INVALID", 400, text().settingInvalid(key));
    Object.assign(record, fields, { updatedAt: new Date().toISOString() });
    this.#write(index);
    return record;
  }

  remove(id, { deleteData = false } = {}) {
    checkId(id);
    const index = this.#read();
    if (!index.mods[id]) throw unknown(id);
    delete index.mods[id];
    this.#write(index);
    this.#dropLogBuffer(id);
    fs.rmSync(path.join(this.dir, "installed", id), { recursive: true, force: true });
    fs.rmSync(this.#logFile(id), { force: true });
    if (deleteData) fs.rmSync(this.storageDir(id), { recursive: true, force: true });
  }

  /**
   * Buffers a log line as `<ISO time> <A|M> <text>`: the time it is written, who
   * wrote it (`source` "agentpier" or "mod", set by the caller, never read from the
   * text) and the text as given; the buffer is written at most every 250 ms (or once it holds
   * 64 KiB), so a chatty mod costs one write per batch instead of one per line.
   */
  appendLog(id, line, source) {
    checkId(id);
    const letter = LOG_SOURCES[source];
    if (!letter) throw new Error(`Unknown mod log source: ${source}`);
    let buffer = this.#logBuffers.get(id);
    if (!buffer) {
      buffer = { lines: [], bytes: 0, timer: null };
      this.#logBuffers.set(id, buffer);
    }
    const text = `${new Date().toISOString()} ${letter} ${String(line).replace(/[\r\n]+/g, " ")}\n`;
    buffer.lines.push(text);
    buffer.bytes += Buffer.byteLength(text);
    if (buffer.bytes >= LOG_BUFFER_BYTES) return this.flushLog(id);
    if (!buffer.timer) {
      buffer.timer = setTimeout(() => {
        buffer.timer = null;
        try {
          this.flushLog(id);
        } catch {
          // A failing log write must not break the server; the lines are lost.
        }
      }, LOG_FLUSH_MS);
      buffer.timer.unref?.();
    }
  }

  /** Writes the buffered lines of a mod, trimming the file once it passes the cap. */
  flushLog(id) {
    const buffer = this.#logBuffers.get(id);
    if (!buffer) return;
    this.#dropLogBuffer(id);
    if (!buffer.lines.length) return;
    const file = this.#logFile(id);
    privateDirectory(path.dirname(file));
    fs.appendFileSync(file, buffer.lines.join(""), { mode: 0o600 });
    if (fs.statSync(file).size <= MAX_LOG_BYTES) return;
    const data = fs.readFileSync(file);
    const cut = data.indexOf(0x0a, data.length >> 1);
    writeLogFile(file, cut < 0 ? Buffer.alloc(0) : data.subarray(cut + 1));
  }

  flushLogs() {
    for (const id of [...this.#logBuffers.keys()]) {
      try {
        this.flushLog(id);
      } catch {
        // Keep flushing the others.
      }
    }
  }

  #dropLogBuffer(id) {
    const buffer = this.#logBuffers.get(id);
    if (buffer) clearTimeout(buffer.timer);
    this.#logBuffers.delete(id);
  }

  readLog(id, { tail = 200 } = {}) {
    this.flushLog(checkId(id));
    let text;
    try {
      text = fs.readFileSync(this.#logFile(id), "utf8");
    } catch {
      return [];
    }
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return tail > 0 ? lines.slice(-tail).map(parseLogLine) : [];
  }
}

const LOG_SOURCES = { agentpier: "A", mod: "M" };
const STORED = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z) ([AM]) /;

/**
 * A stored log line as `{ time, source, text }`. Only the stored prefix decides the
 * source: whatever follows it is text. A line without a time or a source (written
 * before they were stored) is a mod line without a time, never AgentPier's.
 */
export function parseLogLine(line) {
  const match = STORED.exec(line);
  if (!match) return { time: null, source: "mod", text: line };
  return {
    time: match[1],
    source: match[2] === "A" ? "agentpier" : "mod",
    text: line.slice(match[0].length),
  };
}

function writeLogFile(file, data) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, data, { mode: 0o600 });
  fs.renameSync(temp, file);
}
