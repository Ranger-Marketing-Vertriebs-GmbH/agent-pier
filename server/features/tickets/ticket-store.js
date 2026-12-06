import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  privateDirectory,
  writePrivate,
  readJSON,
  problem,
  nameValue,
} from "../../lib/storage.js";
import { createFileTokenBackend } from "../ssh/token-backend.js";
import { validRef } from "../ssh/vault-token-wire.js";
import { TicketSourceError } from "./http-json.js";

const MAX_STARTS = 500;
const DEFAULT_LABEL = "in progress";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const connectionId = /^[A-Za-z0-9_-]+$/;
const loopback = new Set(["127.0.0.1", "[::1]", "::1", "localhost"]);
const PLACEMENT = Object.freeze({ in: "header", name: "x-api-key", prefix: "" });

function baseUrlValue(value) {
  const invalid = () => problem(serverMessages.tickets.invalidBaseUrl);
  if (typeof value !== "string" || !value || value.length > 2048) throw invalid();
  if (/[\s\\\x00-\x1f\x7f]/.test(value) || /[?#]/.test(value)) throw invalid();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  if (url.username || url.password || url.search || url.hash || !url.hostname)
    throw invalid();
  if (url.protocol === "http:") {
    if (!loopback.has(url.hostname)) throw invalid();
  } else if (url.protocol !== "https:") throw invalid();
  return (url.origin + url.pathname).replace(/\/+$/, "");
}
function slugValue(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value))
    throw problem(serverMessages.tickets.invalidWorkspace);
  return value;
}
function tokenValue(value) {
  if (typeof value !== "string" || value.length > 16384 || /[\x00-\x1f\x7f]/.test(value))
    throw problem(serverMessages.tickets.invalidToken);
  return value.trim();
}
function labelValue(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > 50 ||
    /[\x00-\x1f\x7f,]/.test(value)
  )
    throw problem(serverMessages.tickets.invalidLabel);
  return value.trim();
}
function planeLink(value) {
  if (value == null) return null;
  const invalid = () => problem(serverMessages.tickets.invalidLink);
  if (typeof value !== "object" || Array.isArray(value)) throw invalid();
  if (typeof value.connectionId !== "string" || !connectionId.test(value.connectionId))
    throw invalid();
  if (typeof value.planeProjectId !== "string" || !uuid.test(value.planeProjectId))
    throw invalid();
  if (value.inProgressStateId != null && !uuid.test(String(value.inProgressStateId)))
    throw invalid();
  if (typeof value.identifier !== "string" || !/^[A-Z0-9]{1,12}$/.test(value.identifier))
    throw invalid();
  return {
    connectionId: value.connectionId,
    planeProjectId: value.planeProjectId,
    identifier: value.identifier,
    name: nameValue(value.name),
    inProgressStateId: value.inProgressStateId ?? null,
  };
}
function startRecord(value, now = Date.now) {
  const invalid = () => problem(serverMessages.tickets.invalidStart);
  if (!value || typeof value !== "object") throw invalid();
  const text = (field, max) => {
    if (typeof value[field] !== "string" || !value[field] || value[field].length > max)
      throw invalid();
    return value[field];
  };
  if (!["github", "plane"].includes(value.source)) throw invalid();
  if (!["session", "pipeline"].includes(value.kind)) throw invalid();
  const writeBack = value.writeBack || { state: "pending" };
  if (!["pending", "done", "failed"].includes(writeBack.state)) throw invalid();
  return {
    id: typeof value.id === "string" && value.id ? value.id : randomUUID(),
    projectId: text("projectId", 200),
    source: value.source,
    key: text("key", 300),
    title: typeof value.title === "string" ? value.title.slice(0, 500) : "",
    url: typeof value.url === "string" ? value.url.slice(0, 2048) : "",
    kind: value.kind,
    targetId: text("targetId", 200),
    startedAt: Number.isFinite(value.startedAt) ? value.startedAt : now(),
    writeBack: {
      state: writeBack.state,
      ...(typeof writeBack.code === "string" && writeBack.code
        ? { code: writeBack.code.slice(0, 64) }
        : {}),
    },
  };
}

/**
 * Plane connections (host-scoped tokens in private files), per-project ticket
 * links and the records of started tickets. Tokens never enter the JSON file.
 *
 * A connection's secret file holds its API key as `{ token }`, or `{ vaultRef }` when
 * the key lives in the vault (`tokens`, server/features/ssh/token-backend.js) and Plane
 * requests go through the vault's forwarder, which inserts the `X-API-Key` header.
 */
export class TicketStore {
  constructor({ dataDir, now = Date.now, tokens = createFileTokenBackend() }) {
    this.dataDir = dataDir;
    this.now = now;
    this.tokens = tokens;
    this.file = path.join(dataDir, "ticket-sources.json");
    this.secretDir = privateDirectory(path.join(dataDir, "ticket-source-secrets"));
    let saved;
    try {
      saved = readJSON(this.file, {});
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      // A damaged file starts empty; the unreadable copy is kept for the owner.
      fs.renameSync(this.file, `${this.file}.corrupt-${this.now()}`);
      saved = {};
    }
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) saved = {};
    this.connections = Array.isArray(saved.connections) ? saved.connections : [];
    this.projects = Array.isArray(saved.projects) ? saved.projects : [];
    this.startRecords = Array.isArray(saved.starts) ? saved.starts : [];
    // An "In progress" write-back cut off by a restart never finishes on its own.
    for (const record of this.startRecords)
      if (record?.writeBack?.state === "pending")
        record.writeBack = { state: "failed", code: "interrupted" };
  }
  save() {
    writePrivate(this.file, {
      version: 1,
      connections: this.connections,
      projects: this.projects,
      starts: this.startRecords,
    });
  }
  secretFile(id) {
    if (typeof id !== "string" || !connectionId.test(id))
      throw problem(serverMessages.tickets.connectionNotFound, 404);
    return path.join(this.secretDir, `${id}.json`);
  }
  publicConnection(item) {
    return {
      id: item.id,
      kind: "plane",
      name: item.name,
      baseUrl: item.baseUrl,
      workspaceSlug: item.workspaceSlug,
      hasSecret: this.credential(item.id) !== null,
      createdAt: item.createdAt,
    };
  }
  listConnections() {
    return this.connections.map((item) => this.publicConnection(item));
  }
  find(id) {
    const item = this.connections.find((entry) => entry.id === id);
    if (!item) throw problem(serverMessages.tickets.connectionNotFound, 404);
    return item;
  }
  connection(id) {
    return this.publicConnection(this.find(id));
  }
  /**
   * The checked fields of a new connection (`current` null: the key is required) or of
   * an update of `current` (missing fields keep their value; `secret` is "" when no key
   * was sent, and a new origin needs the key again).
   */
  checkConnection({ name, baseUrl, workspaceSlug, token } = {}, current = null) {
    if (!current) {
      const checked = {
        name: nameValue(name),
        baseUrl: baseUrlValue(baseUrl),
        workspaceSlug: slugValue(workspaceSlug),
      };
      const secret = tokenValue(token);
      if (!secret) throw problem(serverMessages.tickets.tokenRequired);
      return { ...checked, secret };
    }
    const next = {
      name: name === undefined ? current.name : nameValue(name),
      baseUrl: baseUrl === undefined ? current.baseUrl : baseUrlValue(baseUrl),
      workspaceSlug:
        workspaceSlug === undefined ? current.workspaceSlug : slugValue(workspaceSlug),
    };
    const secret = token === undefined || token === null ? "" : tokenValue(token);
    // The saved key belongs to its host: a new origin needs the key again, so the old
    // one never goes to an address it was not entered for.
    if (!secret && new URL(next.baseUrl).origin !== new URL(current.baseUrl).origin)
      throw problem(serverMessages.tickets.tokenRequiredForAddress);
    return { ...next, secret };
  }
  /** Where the vault puts a connection's key: `X-API-Key` for the base URL's origin. */
  planeBinding(baseUrl) {
    return {
      kind: "plane",
      origin: new URL(baseUrl).origin,
      placement: { ...PLACEMENT },
    };
  }
  /** `vaultRef`: the key is in the vault under this ref; the file keeps only the ref. */
  createConnection(input, { vaultRef = null } = {}) {
    const { secret, ...checked } = this.checkConnection(input);
    const item = { id: randomUUID(), ...checked, createdAt: this.now() };
    writePrivate(this.secretFile(item.id), vaultRef ? { vaultRef } : { token: secret });
    this.connections.push(item);
    try {
      this.save();
    } catch (error) {
      this.connections.pop();
      fs.rmSync(this.secretFile(item.id), { force: true });
      throw error;
    }
    return this.publicConnection(item);
  }
  /**
   * `keyFor`: the base URL the new key was put into the vault for. When another update
   * moved the connection to another origin meanwhile, the key is refused (409).
   */
  updateConnection(id, input, { vaultRef = null, keyFor = null } = {}) {
    const item = this.find(id);
    const { secret, ...next } = this.checkConnection(input, item);
    if (secret && keyFor && new URL(next.baseUrl).origin !== new URL(keyFor).origin)
      throw problem(serverMessages.tickets.tokenRequiredForAddress, 409);
    if (secret)
      writePrivate(this.secretFile(id), vaultRef ? { vaultRef } : { token: secret });
    Object.assign(item, next);
    this.save();
    return this.publicConnection(item);
  }
  /**
   * `known(projectId)`: whether the project still exists. A link of a project that is
   * not known now does not keep the connection in use; it stays as it is.
   */
  removeConnection(id, { known = () => true } = {}) {
    const item = this.find(id);
    if (
      this.projects.some(
        (link) => link.plane?.connectionId === id && known(link.projectId),
      )
    )
      throw problem(serverMessages.tickets.connectionInUse, 409);
    this.connections = this.connections.filter((entry) => entry !== item);
    this.save();
    fs.rmSync(this.secretFile(id), { force: true });
  }
  // The secret file of one connection, or null for a malformed id or a missing file.
  savedSecret(id) {
    if (typeof id !== "string" || !connectionId.test(id)) return null;
    return readJSON(this.secretFile(id), null);
  }
  /** Server-internal: the saved token of one connection, never routed. */
  token(id) {
    const saved = this.savedSecret(id);
    return typeof saved?.token === "string" && saved.token ? saved.token : null;
  }
  /**
   * The vault ref the connection's secret file names, or null; also null when the file
   * cannot be read (the adapter's markers() is the strict reading).
   */
  marker(id) {
    let ref;
    try {
      ref = this.savedSecret(id)?.vaultRef;
    } catch {
      return null;
    }
    return validRef(ref) ? ref : null;
  }
  /**
   * `{ token }`, `{ ref }` or null. A marker counts while the vault may hold its ref:
   * a vault that has not answered yet keeps it, one that lists no such ref does not.
   */
  credential(id) {
    const saved = this.savedSecret(id);
    if (typeof saved?.token === "string" && saved.token) return { token: saved.token };
    const ref = saved?.vaultRef;
    if (validRef(ref) && this.tokens.holds(ref) !== false) return { ref };
    return null;
  }
  /** The fetch through the vault's forwarder for `ref`; unreachable without one. */
  vaultFetch(ref) {
    try {
      return this.tokens.access(ref).fetchImpl;
    } catch {
      throw new TicketSourceError("unreachable");
    }
  }
  /** The adapter of the move to the vault and the reconciliation (token-backend.js). */
  tokenStore() {
    const store = this;
    const find = (id) => store.connections.find((item) => item.id === id);
    return {
      kind: "plane",
      // Every ref a secret file names, also of files no connection lists; a store that
      // cannot be read throws, so no record is taken for unused.
      markers() {
        readJSON(store.file, {}); // throws when ticket-sources.json cannot be read
        const refs = new Set();
        for (const name of fs.readdirSync(store.secretDir)) {
          if (!name.endsWith(".json")) continue;
          const ref = readJSON(path.join(store.secretDir, name), null)?.vaultRef;
          if (validRef(ref)) refs.add(ref);
        }
        return [...refs];
      },
      plaintext() {
        return store.connections.flatMap((item) => {
          const secret = store.token(item.id);
          if (!secret) return [];
          const { origin, placement } = store.planeBinding(item.baseUrl);
          return [{ id: item.id, origin, placement, secret }];
        });
      },
      commit(id, ref, secret) {
        if (!validRef(ref) || !find(id) || store.token(id) !== secret) return false;
        writePrivate(store.secretFile(id), { vaultRef: ref });
        return true;
      },
      settle() {},
      takeIn(ref, secret) {
        const item = store.connections.find((entry) => store.marker(entry.id) === ref);
        if (!item) return false;
        writePrivate(store.secretFile(item.id), { token: secret });
        return true;
      },
    };
  }
  projectLink(projectId) {
    const link = this.projects.find((entry) => entry.projectId === projectId);
    return {
      projectId,
      repoPath: link?.repoPath ?? null,
      plane: link?.plane ?? null,
      github: { inProgressLabel: link?.github?.inProgressLabel || DEFAULT_LABEL },
    };
  }
  setProjectLink(projectId, repoPath, { plane, github } = {}) {
    if (typeof projectId !== "string" || !projectId)
      throw problem(serverMessages.tickets.invalidLink);
    if (typeof repoPath !== "string" || !repoPath || /\x00/.test(repoPath))
      throw problem(serverMessages.tickets.invalidLink);
    const checkedPlane = planeLink(plane);
    if (checkedPlane) this.find(checkedPlane.connectionId);
    const label =
      github?.inProgressLabel === undefined
        ? DEFAULT_LABEL
        : labelValue(github.inProgressLabel);
    const link = {
      projectId,
      repoPath,
      plane: checkedPlane,
      github: { inProgressLabel: label },
    };
    this.projects = [...this.projects.filter((e) => e.projectId !== projectId), link];
    this.save();
    return this.projectLink(projectId);
  }
  /** Whether a link or a start record still names the project. */
  ownsProject(projectId) {
    return (
      this.projects.some((link) => link.projectId === projectId) ||
      this.startRecords.some((record) => record.projectId === projectId)
    );
  }
  /** Drops a deleted project's link and start records; an unknown id changes nothing. */
  removeProject(projectId) {
    if (!this.ownsProject(projectId)) return;
    const before = [this.projects, this.startRecords];
    this.projects = this.projects.filter((link) => link.projectId !== projectId);
    this.startRecords = this.startRecords.filter((r) => r.projectId !== projectId);
    try {
      this.save();
    } catch (error) {
      [this.projects, this.startRecords] = before;
      throw error;
    }
  }
  /**
   * Moves a project's link and start records to the project it became. When both have
   * a link they merge field by field, the new project's value winning: its Plane link
   * when it has one, else the old one; its GitHub label unless it is the default.
   */
  moveProject(fromId, toId) {
    if (fromId === toId || !this.ownsProject(fromId)) return;
    const from = this.projects.find((link) => link.projectId === fromId);
    const to = this.projects.find((link) => link.projectId === toId);
    const before = [this.projects, this.startRecords];
    const label = (link) => link?.github?.inProgressLabel || DEFAULT_LABEL;
    const merged = from && {
      projectId: toId,
      repoPath: to?.repoPath ?? from.repoPath,
      plane: to?.plane ?? from.plane ?? null,
      github: {
        inProgressLabel: label(to) !== DEFAULT_LABEL ? label(to) : label(from),
      },
    };
    this.projects = [
      ...this.projects.filter((link) => link !== from && link !== to),
      ...(merged ? [merged] : to ? [to] : []),
    ];
    this.startRecords = this.startRecords.map((record) =>
      record.projectId === fromId ? { ...record, projectId: toId } : record,
    );
    try {
      this.save();
    } catch (error) {
      [this.projects, this.startRecords] = before;
      throw error;
    }
  }
  starts(projectId) {
    return this.startRecords
      .filter((record) => record.projectId === projectId)
      .sort((a, b) => b.startedAt - a.startedAt);
  }
  findStart(projectId, source, key) {
    return this.starts(projectId).find((r) => r.source === source && r.key === key);
  }
  addStart(record) {
    const saved = startRecord(record, this.now);
    this.startRecords.push(saved);
    if (this.startRecords.length > MAX_STARTS)
      this.startRecords = [...this.startRecords]
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, MAX_STARTS);
    this.save();
    return saved;
  }
  patchStart(id, patch = {}) {
    const index = this.startRecords.findIndex((record) => record.id === id);
    if (index < 0) throw problem(serverMessages.tickets.startNotFound, 404);
    const current = this.startRecords[index];
    const next = startRecord(
      {
        ...current,
        writeBack: patch.writeBack ?? current.writeBack,
        title: patch.title ?? current.title,
        targetId: patch.targetId ?? current.targetId,
      },
      this.now,
    );
    this.startRecords[index] = next;
    this.save();
    return next;
  }
}
