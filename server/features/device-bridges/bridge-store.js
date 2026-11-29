import fs from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readJSON, writePrivate } from "../../lib/storage.js";

/*
 * The paired device bridges, in `<data>/devices/bridges.json`
 * (`{ version: 1, bridges, retired }`), a feature-owned file beside the device
 * records. A bridge is
 *
 *   { id, name, tokenHash, createdAt, lastSeenAt, origin }
 *
 * `id` is `b-<12 hex>` and is never handed out again: `retired` keeps the ids of
 * every bridge that was unpaired, so a phone record or a grant that still names one
 * can never come to mean another computer. `tokenHash` is the SHA-256 (hex) of the
 * bridge's token; the token itself is never stored. `origin` is the AgentPier
 * address the bridge was paired through (bridge-endpoint.js `bridgeOrigin`).
 *
 * What the store hands out is a copy without `tokenHash`. A file that cannot be
 * read as that is kept aside as `bridges.json.damaged-<time>` and the store starts
 * from what was still valid (nothing, when the file is cut off): those computers
 * must be paired again, which the log line says.
 */
const refusal = (code, status) => Object.assign(Error(code), { code, status });
const isHash = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
export const isBridgeId = (value) =>
  typeof value === "string" && /^b-[0-9a-f]{12}$/.test(value);
// lastSeenAt is written at most this often per bridge.
const SEEN_MS = 60_000;

/** The name as stored: trimmed, 1 to 64 characters, no control characters. */
export function bridgeName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || [...name].length > 64 || /[\u0000-\u001f\u007f-\u009f]/.test(name))
    throw refusal("DEVICE_BRIDGE_NAME_INVALID", 400);
  return name;
}

const origin = (value) => (typeof value === "string" ? value.slice(0, 300) : "");
const time = (value) => value === null || Number.isSafeInteger(value);
const valid = (record) =>
  isBridgeId(record?.id) &&
  typeof record.name === "string" &&
  record.name.length > 0 &&
  isHash(record.tokenHash) &&
  Number.isSafeInteger(record.createdAt) &&
  time(record.lastSeenAt) &&
  typeof record.origin === "string";

const view = ({ tokenHash: _hash, ...record }) => ({ ...record });

function copyAside(file, target) {
  fs.copyFileSync(file, target, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target, 0o600);
}

export class BridgeStore {
  /**
   * `write(file, value)` writes the file atomically, `keepAside(file, target)`
   * copies a damaged file, `log(line)` hears of it and `random(size)` gives the
   * bytes of a new id; tests replace them.
   */
  constructor({
    dataDir,
    now = Date.now,
    random = randomBytes,
    write = writePrivate,
    keepAside = copyAside,
    log = console.warn,
  }) {
    Object.assign(this, { now, random, write, keepAside, log });
    this.file = path.join(dataDir, "devices", "bridges.json");
    this.damaged = false;
    let stored = null;
    try {
      stored = readJSON(this.file, null);
    } catch {
      this.damaged = true;
    }
    const listed = Array.isArray(stored?.bridges) ? stored.bridges : null;
    const retired = Array.isArray(stored?.retired) ? stored.retired : null;
    this.bridges = (listed ?? []).filter(valid).map((record) => ({ ...record }));
    this.retired = (retired ?? []).filter(isBridgeId);
    if (stored !== null && (!listed || !retired)) this.damaged = true;
    if (
      this.bridges.length !== (listed?.length ?? 0) ||
      this.retired.length !== (retired?.length ?? 0)
    )
      this.damaged = true;
    if (this.damaged) this.#recover();
  }
  #aside() {
    for (let at = this.now(); ; at++) {
      const target = `${this.file}.damaged-${at}`;
      try {
        this.keepAside(this.file, target);
        this.damaged = false;
        return path.basename(target);
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
    }
  }
  #recover() {
    let kept = null;
    try {
      kept = this.#aside();
      this.#write();
    } catch {
      // Told below; while the copy is missing, every later write tries it again.
    }
    this.log(
      `Device bridges: bridges.json was damaged and ${
        kept ? `is kept as ${kept}` : "could not be kept aside (nothing overwrites it)"
      }; ${this.bridges.length} bridge(s) were kept, every other computer must be paired again.`,
    );
  }
  #write(bridges = this.bridges, retired = this.retired) {
    this.write(this.file, { version: 1, bridges, retired });
  }
  // The file is written first: a failed write changes nothing in memory either.
  #save(bridges, retired = this.retired) {
    if (this.damaged) this.#aside();
    this.#write(bridges, retired);
    this.bridges = bridges;
    this.retired = retired;
  }
  #find(id) {
    const found = this.bridges.find((bridge) => bridge.id === id);
    if (!found) throw refusal("DEVICE_BRIDGE_NOT_FOUND", 404);
    return found;
  }
  #id() {
    let id;
    do id = `b-${Buffer.from(this.random(6)).toString("hex").slice(0, 12)}`;
    while (
      !isBridgeId(id) ||
      this.retired.includes(id) ||
      this.bridges.some((bridge) => bridge.id === id)
    );
    return id;
  }
  #update(id, changes) {
    const found = this.#find(id);
    const updated = { ...found, ...changes };
    this.#save(this.bridges.map((bridge) => (bridge.id === id ? updated : bridge)));
    return view(updated);
  }
  list() {
    return this.bridges.map(view);
  }
  /** The bridge `id`. Throws DEVICE_BRIDGE_NOT_FOUND (404). */
  get(id) {
    return view(this.#find(id));
  }
  /** The bridge whose token has the SHA-256 `hash` (hex), or null. */
  byTokenHash(hash) {
    if (!isHash(hash)) return null;
    const wanted = Buffer.from(hash, "hex");
    const found = this.bridges.find((bridge) =>
      timingSafeEqual(Buffer.from(bridge.tokenHash, "hex"), wanted),
    );
    return found ? view(found) : null;
  }
  create({ name, tokenHash, origin: from }) {
    if (!isHash(tokenHash)) throw new TypeError("tokenHash must be a SHA-256 hex digest");
    const record = {
      id: this.#id(),
      name: bridgeName(name),
      tokenHash,
      createdAt: this.now(),
      lastSeenAt: null,
      origin: origin(from),
    };
    this.#save([...this.bridges, record]);
    return view(record);
  }
  /** A re-paired computer keeps its id under a new token (and name and origin). */
  replace(id, { tokenHash, name, origin: from }) {
    if (!isHash(tokenHash)) throw new TypeError("tokenHash must be a SHA-256 hex digest");
    return this.#update(id, { tokenHash, name: bridgeName(name), origin: origin(from) });
  }
  rename(id, name) {
    return this.#update(id, { name: bridgeName(name) });
  }
  /**
   * The bridge was connected at `at`; written at most once a minute per bridge
   * unless `force` (the end of a link, whose time must not be a minute stale).
   */
  seen(id, at = this.now(), { force = false } = {}) {
    const found = this.bridges.find((bridge) => bridge.id === id);
    if (!found || found.lastSeenAt === at) return;
    if (!force && found.lastSeenAt !== null && at - found.lastSeenAt < SEEN_MS) return;
    this.#update(id, { lastSeenAt: at });
  }
  /** Unpairs `id`: its record goes and its id is never handed out again. */
  remove(id) {
    this.#find(id);
    this.#save(
      this.bridges.filter((bridge) => bridge.id !== id),
      [...this.retired, id],
    );
  }
}
