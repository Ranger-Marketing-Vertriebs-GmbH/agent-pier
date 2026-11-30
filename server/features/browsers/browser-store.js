import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { readJSON, writePrivate } from "../../lib/storage.js";

/*
 * The owner's named browsers for coding sessions: `<data>/browsers/browsers.json`,
 *
 *   { version: 1, browsers: { "<id>": { name, headless, allowPrivateNetwork,
 *     projectIds, createdAt, lastUsedAt } } }
 *
 * `projectIds` are the projects whose owner-started sessions inherit the browser.
 * Each browser keeps its profile in `folder(id)`. A file that cannot be read holds no
 * browsers. A change is written to the file before it counts in memory.
 * `onChange()` hears every change.
 */
const idPattern = /^b-[0-9a-f]{12}$/;
const plain = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const fail = (code, status) => Object.assign(new Error(code), { code, status });
export const isBrowserId = (id) => typeof id === "string" && idPattern.test(id);

function nameOf(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 60) throw fail("BROWSER_INVALID", 400);
  return name;
}
function projectsOf(value) {
  if (
    !Array.isArray(value) ||
    value.some((id) => typeof id !== "string" || !id || id.length > 500)
  )
    throw fail("BROWSER_INVALID", 400);
  return [...new Set(value)];
}
function flag(value) {
  if (typeof value !== "boolean") throw fail("BROWSER_INVALID", 400);
  return value;
}

export class BrowserStore {
  constructor({ dataDir, now = Date.now, onChange = null }) {
    this.root = path.join(path.resolve(dataDir), "browsers");
    this.file = path.join(this.root, "browsers.json");
    this.now = now;
    this.onChange = onChange;
    this.browsers = this.#load();
  }
  #load() {
    const entries = new Map();
    let stored;
    try {
      stored = readJSON(this.file, null);
    } catch {
      return entries;
    }
    const listed = plain(stored) && plain(stored.browsers) ? stored.browsers : {};
    for (const [id, value] of Object.entries(listed)) {
      if (!isBrowserId(id) || !plain(value)) continue;
      try {
        entries.set(id, {
          name: nameOf(value.name),
          headless: value.headless === true,
          allowPrivateNetwork: value.allowPrivateNetwork === true,
          projectIds: projectsOf(value.projectIds ?? []),
          createdAt: Number(value.createdAt) || 0,
          lastUsedAt: Number(value.lastUsedAt) || 0,
        });
      } catch {
        // An entry of another shape is no browser.
      }
    }
    return entries;
  }
  #commit(next) {
    writePrivate(this.file, { version: 1, browsers: Object.fromEntries(next) });
    this.browsers = next;
  }
  #announce() {
    try {
      this.onChange?.();
    } catch {
      console.error("AgentPier could not announce a browser change.");
    }
  }
  #view(id, entry) {
    return { id, ...entry, projectIds: [...entry.projectIds] };
  }
  #taken(name, except) {
    const lower = name.toLowerCase();
    for (const [id, entry] of this.browsers)
      if (id !== except && entry.name.toLowerCase() === lower)
        throw fail("BROWSER_NAME_TAKEN", 409);
  }
  list() {
    return [...this.browsers]
      .map(([id, entry]) => this.#view(id, entry))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  get(id) {
    const entry = this.browsers.get(id);
    return entry ? this.#view(id, entry) : null;
  }
  folder(id) {
    if (!isBrowserId(id)) throw TypeError("Not a browser id.");
    return path.join(this.root, id);
  }
  create({ name, headless = false, allowPrivateNetwork = false, projectIds = [] } = {}) {
    const entry = {
      name: nameOf(name),
      headless: flag(headless),
      allowPrivateNetwork: flag(allowPrivateNetwork),
      projectIds: projectsOf(projectIds),
      createdAt: this.now(),
      lastUsedAt: 0,
    };
    this.#taken(entry.name, null);
    let id;
    do id = `b-${randomBytes(6).toString("hex")}`;
    while (this.browsers.has(id));
    this.#commit(new Map(this.browsers).set(id, entry));
    this.#announce();
    return this.#view(id, entry);
  }
  update(id, patch = {}) {
    const current = this.browsers.get(id);
    if (!current) throw fail("BROWSER_NOT_FOUND", 404);
    const entry = { ...current };
    if (patch.name !== undefined) entry.name = nameOf(patch.name);
    if (patch.headless !== undefined) entry.headless = flag(patch.headless);
    if (patch.allowPrivateNetwork !== undefined)
      entry.allowPrivateNetwork = flag(patch.allowPrivateNetwork);
    if (patch.projectIds !== undefined) entry.projectIds = projectsOf(patch.projectIds);
    this.#taken(entry.name, id);
    this.#commit(new Map(this.browsers).set(id, entry));
    this.#announce();
    return this.#view(id, entry);
  }
  /** Removes the record; the profile folder is the caller's (after the process ended). */
  remove(id) {
    if (!this.browsers.has(id)) return false;
    const next = new Map(this.browsers);
    next.delete(id);
    this.#commit(next);
    this.#announce();
    return true;
  }
  /** Notes a use. Quiet: not announced, and a failed write loses only the time. */
  touch(id) {
    const current = this.browsers.get(id);
    if (!current) return;
    try {
      this.#commit(
        new Map(this.browsers).set(id, { ...current, lastUsedAt: this.now() }),
      );
    } catch {
      // Only the time of the last use is lost.
    }
  }
  /** Removes the profile folder of `id`. */
  removeFolder(id) {
    fs.rmSync(this.folder(id), { recursive: true, force: true });
  }
}
