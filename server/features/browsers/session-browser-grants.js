import fs from "node:fs";
import path from "node:path";
import { readJSON, writePrivate } from "../../lib/storage.js";
import { readGrants } from "../devices/grant-file.js";
import { deviceEligible } from "../devices/session-device-grants.js";
import { validateSshProjectBinding as validateBinding } from "../ssh/ssh-project-scope.js";
import { isBrowserId } from "./browser-store.js";

/*
 * Which browsers a coding session may use: `<data>/browsers/session-grants.json`,
 *
 *   { version: 1, sessions: { "<session id>": { createdAt, projectId,
 *     projectBinding, inherit, browserIds } } }
 *
 * `browserIds` are the explicit grants. `inherit` is true for a session the owner
 * started (no `startedBy`): it also gets the browsers assigned to its project
 * (`projectId`), as long as its folder still is that project (`projectBinding` is
 * validated). An agent-started or Autopilot session gets explicit grants only.
 *
 * Like the device grants, an entry counts only while the session's own file
 * (`<data>/sessions/<id>.json`) exists with the same `createdAt`.
 * `onChange()` hears every change.
 */
const sessionId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const MAX_BROWSERS = 20;
const plain = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const invalid = () =>
  Object.assign(new Error("BROWSER_ASSIGNMENT_INVALID"), {
    code: "BROWSER_ASSIGNMENT_INVALID",
    status: 400,
  });

/** Whether `session` can be given browsers: the same sessions that can get devices. */
export const browserEligible = (session, options) => deviceEligible(session, options);

export class SessionBrowserGrants {
  constructor({ dataDir, store, now, log, validateSshProjectBinding = validateBinding }) {
    this.store = store;
    this.validateBinding = validateSshProjectBinding;
    this.file = path.join(path.resolve(dataDir), "browsers", "session-grants.json");
    this.sessions = path.join(path.resolve(dataDir), "sessions");
    this.onChange = null;
    this.entries = readGrants(
      this.file,
      "sessions",
      (id, entry) =>
        sessionId.test(id) && plain(entry) && Array.isArray(entry.browserIds)
          ? {
              createdAt: entry.createdAt,
              projectId: typeof entry.projectId === "string" ? entry.projectId : null,
              projectBinding: plain(entry.projectBinding) ? entry.projectBinding : null,
              inherit: entry.inherit === true,
              browserIds: [...new Set(entry.browserIds.filter(isBrowserId))],
            }
          : null,
      {
        now,
        log,
        label: "Browsers for coding sessions",
        rewrite: (entries) => this.#store(entries),
      },
    );
  }
  #store(entries) {
    if (entries.size)
      writePrivate(this.file, { version: 1, sessions: Object.fromEntries(entries) });
    else fs.rmSync(this.file, { force: true });
    this.entries = entries;
  }
  #announce() {
    try {
      this.onChange?.();
    } catch {
      console.error("AgentPier could not announce a session's browser access.");
    }
  }
  #commit(change) {
    const next = new Map(this.entries);
    change(next);
    this.#store(next);
    this.#announce();
  }
  /** What the own file of session `id` says of it now, or null once it is removed. */
  session(id) {
    if (!sessionId.test(String(id))) return null;
    try {
      const stored = readJSON(path.join(this.sessions, `${id}.json`), null);
      return stored?.id === id ? stored : null;
    } catch {
      return null;
    }
  }
  #entry(session) {
    const entry = this.entries.get(session?.id);
    return entry && entry.createdAt === session.createdAt ? entry : null;
  }
  /** `{ browserIds }` as given, or BROWSER_ASSIGNMENT_INVALID (400); nothing is no browser. */
  validate(access) {
    if (access === undefined || access === null) return { browserIds: [] };
    if (!plain(access) || Object.keys(access).some((key) => key !== "browserIds"))
      throw invalid();
    return { browserIds: this.#ids(access.browserIds) };
  }
  #ids(browserIds) {
    if (browserIds === undefined) return [];
    if (!Array.isArray(browserIds) || browserIds.length > MAX_BROWSERS) throw invalid();
    for (const id of browserIds)
      if (!isBrowserId(id) || !this.store.get(id)) throw invalid();
    return [...new Set(browserIds)];
  }
  /**
   * At launch: the explicit browsers and the project the session started in. An owner-
   * started session inherits its project's browsers. Nothing to keep means no entry.
   */
  record(session, { browserIds, projectBinding, inherit } = {}) {
    if (!sessionId.test(String(session?.id))) throw invalid();
    const ids = this.#ids(browserIds);
    const binding = plain(projectBinding) ? projectBinding : null;
    if (!ids.length && !binding) return;
    this.#commit((entries) =>
      entries.set(session.id, {
        createdAt: session.createdAt,
        projectId: binding?.projectId ?? null,
        projectBinding: binding,
        inherit: inherit ?? !session.startedBy,
        browserIds: ids,
      }),
    );
  }
  /** Replaces the explicit browsers of `session`; its project stays as recorded. */
  set(session, { browserIds } = {}) {
    if (!sessionId.test(String(session?.id))) throw invalid();
    const ids = this.#ids(browserIds);
    const old = this.#entry(session);
    if (!ids.length && !old?.projectBinding) {
      if (this.entries.has(session.id))
        this.#commit((entries) => entries.delete(session.id));
      return this.get(session);
    }
    this.#commit((entries) =>
      entries.set(session.id, {
        createdAt: session.createdAt,
        projectId: old?.projectId ?? null,
        projectBinding: old?.projectBinding ?? null,
        inherit: old ? old.inherit : false,
        browserIds: ids,
      }),
    );
    return this.get(session);
  }
  #inheritedOf(entry) {
    if (!entry?.inherit || !entry.projectId) return [];
    return this.store
      .list()
      .filter((browser) => browser.projectIds.includes(entry.projectId))
      .map((browser) => ({ id: browser.id, projectId: entry.projectId }));
  }
  /** `{ browserIds, inherited: [{ id, projectId }] }`, the project not validated. */
  get(session) {
    const entry = this.#entry(session);
    return {
      browserIds: entry ? entry.browserIds.filter((id) => this.store.get(id)) : [],
      inherited: this.#inheritedOf(entry),
    };
  }
  /** Explicit browsers plus inherited ones, the latter only while the folder still is the project. */
  async effective(session) {
    const entry = this.#entry(session);
    if (!entry || !this.session(session.id)) return [];
    const { browserIds, inherited } = this.get(session);
    const ids = new Set(browserIds);
    if (inherited.length) {
      try {
        await this.validateBinding(entry.projectBinding);
        for (const item of inherited) ids.add(item.id);
      } catch {
        // The folder is no longer the project: nothing is inherited.
      }
    }
    return [...ids];
  }
  /** `effective` of the session with id `id`, as its own file has it; none without one. */
  async effectiveFor(id) {
    const session = this.session(id);
    return session ? this.effective(session) : [];
  }
  /** Session `id` was removed or its launch failed. Never throws. */
  discard(id) {
    if (this.entries.has(id))
      try {
        const next = new Map(this.entries);
        next.delete(id);
        this.#store(next);
      } catch (error) {
        console.error(
          `AgentPier could not remove a session's browser access: ${error?.code || "unknown error"}`,
        );
      }
    this.#announce();
  }
  /** Browser `browserId` was removed: no session keeps a grant for it. */
  dropBrowser(browserId) {
    const next = new Map(this.entries);
    let changed = false;
    for (const [id, entry] of this.entries) {
      if (!entry.browserIds.includes(browserId)) continue;
      changed = true;
      const browserIds = entry.browserIds.filter((item) => item !== browserId);
      if (browserIds.length || entry.projectBinding)
        next.set(id, { ...entry, browserIds });
      else next.delete(id);
    }
    if (!changed) return;
    this.#store(next);
    this.#announce();
  }
}
