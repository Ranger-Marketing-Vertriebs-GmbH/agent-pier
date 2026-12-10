// Write-once bound records of one vault instance, one file per (id, revision):
// <root>/<id>/<revision>.json, mode 0600 in 0700 folders. The kind of record (an SFTP
// password, a mail password) brings its own normalize, binding, parse and errors; this
// module keeps the folders, the count and the bounds. Errors carry a code and never a
// field value.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const identifier = /^[0-9a-f-]{36}$/;
const recordName = /^([0-9a-f-]{36})\.json$/;
// The server's endpoint rule (server/features/ssh/ssh-keys.js endpoint()): an IP
// address, or DNS labels of letters, digits and inner hyphens.
const hostName = /^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/;

export const validId = (value) => typeof value === "string" && identifier.test(value);

export function validHost(value) {
  if (typeof value !== "string" || value.length > 253) return false;
  if (isIP(value)) return true;
  if (!hostName.test(value)) return false;
  return value
    .split(".")
    .every(
      (part) => part && part.length <= 63 && !part.startsWith("-") && !part.endsWith("-"),
    );
}

function fsyncFolder(folder) {
  const directory = fs.openSync(folder, "r");
  try {
    fs.fsyncSync(directory);
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EISDIR"].includes(error.code)) throw error;
  } finally {
    fs.closeSync(directory);
  }
}

function readNames(folder) {
  try {
    return fs.readdirSync(folder);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
}

export class RecordFiles {
  #root;

  #idField;

  #maxRecords;

  #maxRevisions;

  #normalize;

  #binding;

  #parse;

  #errors;

  // Record files, counted once from the folders and then kept by put and remove.
  #count;

  /**
   * `normalize(record)` answers the record as stored or null; `binding(stored)` the
   * fields a later put must match; `parse(text, id, revision)` the usable record a
   * file's text holds or null; `errors` makes the `invalid`, `conflict` and `limit`
   * errors.
   */
  constructor({
    root,
    idField,
    maxRecords,
    maxRevisions,
    normalize,
    binding,
    parse,
    errors,
  }) {
    this.#root = root;
    this.#idField = idField;
    this.#maxRecords = maxRecords;
    this.#maxRevisions = maxRevisions;
    this.#normalize = normalize;
    this.#binding = binding;
    this.#parse = parse;
    this.#errors = errors;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
    this.#count = 0;
    for (const id of readNames(root))
      if (validId(id)) this.#count += this.#revisionNames(id).length;
  }

  get root() {
    return this.#root;
  }

  /**
   * Stores a record: "stored" when written. For a pair (id, revision) that exists, only
   * the binding is compared, so the answer never depends on the stored password: the
   * same binding is "same" and changes nothing, whatever password the request carries;
   * another binding is a conflict. A broken file is replaced. Synchronous from the room
   * check to the write, so concurrent requests of one instance cannot both pass it.
   */
  put(record) {
    const stored = this.#normalize(record);
    if (!stored) throw this.#errors.invalid();
    const id = stored[this.#idField];
    const { revision } = stored;
    const folder = path.join(this.#root, id);
    const target = path.join(folder, `${revision}.json`);
    const present = this.#bindingOf(id, revision);
    if (present) {
      if (!isDeepStrictEqual(present, this.#binding(stored)))
        throw this.#errors.conflict();
      return "same";
    }
    const replacing = fs.existsSync(target);
    if (!replacing) {
      if (this.#count + 1 > this.#maxRecords) throw this.#errors.limit();
      if (this.#revisionNames(id).length + 1 > this.#maxRevisions)
        throw this.#errors.limit();
    }
    this.#write(folder, target, JSON.stringify({ version: 1, ...stored }));
    if (!replacing) this.#count += 1;
    return "stored";
  }

  // The binding of a usable record, without its password.
  #bindingOf(id, revision) {
    const record = this.get(id, revision);
    return record ? this.#binding(record) : null;
  }

  /** The full record, password included, or null when absent or broken. */
  get(id, revision) {
    if (!validId(id) || !validId(revision)) return null;
    let text;
    try {
      text = fs.readFileSync(path.join(this.#root, id, `${revision}.json`), "utf8");
    } catch {
      return null;
    }
    return this.#parse(text, id, revision);
  }

  /** The revisions and bindings of an id, sorted by revision; never a password. */
  list(id) {
    if (!validId(id)) return [];
    const entries = [];
    for (const revision of this.#revisionNames(id).sort()) {
      const binding = this.#bindingOf(id, revision);
      if (binding) entries.push({ revision, ...binding });
    }
    return entries;
  }

  /**
   * Removes one revision (`revision`), all but one (`keepRevision`) or all records of
   * an id, and answers how many files it removed.
   */
  remove(id, { revision, keepRevision } = {}) {
    if (!validId(id)) throw this.#errors.invalid();
    if (revision !== undefined && keepRevision !== undefined)
      throw this.#errors.invalid();
    if (revision !== undefined && !validId(revision)) throw this.#errors.invalid();
    if (keepRevision !== undefined && !validId(keepRevision))
      throw this.#errors.invalid();
    const folder = path.join(this.#root, id);
    let removed = 0;
    for (const name of this.#revisionNames(id)) {
      if (revision !== undefined && name !== revision) continue;
      if (keepRevision !== undefined && name === keepRevision) continue;
      try {
        fs.unlinkSync(path.join(folder, `${name}.json`));
        removed += 1;
        this.#count -= 1;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    if (removed > 0) fsyncFolder(folder);
    if (this.#revisionNames(id).length === 0) this.#removeFolder(folder);
    return removed;
  }

  /**
   * How many record files the instance holds, by name: a broken file counts until a put
   * replaces it or a remove deletes it.
   */
  count() {
    return this.#count;
  }

  #revisionNames(id) {
    const names = [];
    for (const name of readNames(path.join(this.#root, id))) {
      const match = recordName.exec(name);
      if (match) names.push(match[1]);
    }
    return names;
  }

  // Leftover temp files of an interrupted write go with the folder.
  #removeFolder(folder) {
    for (const name of readNames(folder))
      if (name.startsWith(".tmp-")) fs.rmSync(path.join(folder, name), { force: true });
    try {
      fs.rmdirSync(folder);
    } catch (error) {
      if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error.code)) return;
      throw error;
    }
    fsyncFolder(this.#root);
  }

  // Temp file, fsync, rename, fsync of the folder (as KeyFiles).
  #write(folder, target, text) {
    if (!fs.existsSync(folder)) {
      fs.mkdirSync(folder, { mode: 0o700 });
      fsyncFolder(this.#root);
    }
    fs.chmodSync(folder, 0o700);
    const temp = path.join(folder, `.tmp-${randomBytes(8).toString("hex")}`);
    try {
      const fd = fs.openSync(temp, "wx", 0o600);
      try {
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, target);
    } catch (error) {
      fs.rmSync(temp, { force: true });
      throw error;
    }
    fsyncFolder(folder);
  }
}
