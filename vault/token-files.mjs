// HTTP token records of one vault instance, one file per token:
// <root>/<ref>.json, mode 0600 in a 0700 folder. A record binds the secret to the
// origin and placement it may be used with. Write-once: a new token is a new ref.
// Record version 1 holds one secret; version 2 (kind oauth) holds an OAuth login whose
// tokens only the daemon itself rewrites (`rewrite`) when it renews them.
// Errors carry a code and never a field value.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  OAUTH_KIND,
  OAUTH_RECORD_VERSION,
  oauthBinding,
  oauthRecord,
  oauthTokens,
  sameBinding,
  sameOAuthBinding,
  tokenLimits,
  tokenRecord,
  validRef,
} from "../server/features/ssh/vault-token-wire.js";

const recordName = /^([0-9a-f-]{36})\.json$/;

const failure = (code, message) => Object.assign(new Error(message), { code });
const invalid = () => failure("VAULT_TOKEN_INVALID", "The token record is invalid");
const conflict = () =>
  failure("VAULT_TOKEN_CONFLICT", "A different token record exists already");
const limit = () =>
  failure("VAULT_TOKEN_LIMIT", "The vault holds the most tokens it allows");

/** The record a file's text holds when it is the usable record of `ref`, else null. */
export function parseTokenRecord(text, ref) {
  if (!validRef(ref)) return null;
  let content;
  try {
    content = JSON.parse(text);
  } catch {
    return null;
  }
  let record = null;
  if (content?.version === 1) record = tokenRecord(content);
  else if (content?.version === OAUTH_RECORD_VERSION && content.kind === OAUTH_KIND)
    record = oauthRecord(content);
  return record && record.ref === ref ? record : null;
}

// A new oauth record from a put: binding and tokens as given, generation 1, state ok.
function newOAuthRecord(value) {
  const binding = oauthBinding(value);
  const tokens = oauthTokens(value);
  if (!binding || !tokens) return null;
  return oauthRecord({
    ref: value.ref,
    ...binding,
    ...tokens,
    generation: 1,
    state: "ok",
  });
}

/**
 * The file text of a record: version 2 for kind oauth (its placement is fixed and not
 * stored), version 1 for every other kind. The export writes the same text.
 */
export function recordText(record) {
  if (record.kind !== OAUTH_KIND) return JSON.stringify({ version: 1, ...record });
  const { placement: _placement, ...rest } = record;
  return JSON.stringify({ version: OAUTH_RECORD_VERSION, ...rest });
}

// Whether a put of `stored` over `present` is the same record: kind oauth on both sides
// with the same OAuth binding, or neither oauth with the same origin and placement.
function samePut(present, stored) {
  const oauth = stored.kind === OAUTH_KIND;
  if (oauth !== (present.kind === OAUTH_KIND)) return false;
  return oauth ? sameOAuthBinding(present, stored) : sameBinding(present, stored);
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

// Temp files a write left behind when the process ended between open and rename: each
// may hold a secret. Regular files only, never through a link; errors are ignored.
function removeLeftovers(folder) {
  for (const name of readNames(folder)) {
    if (!name.startsWith(".tmp-")) continue;
    const file = path.join(folder, name);
    try {
      if (fs.lstatSync(file).isFile()) fs.unlinkSync(file);
    } catch {
      // Tried again at the next open.
    }
  }
}

export class TokenFiles {
  #root;

  #maxTokens;

  // Record files, counted once from the folder and then kept by put and remove.
  #count;

  constructor({ root, maxTokens = tokenLimits.maxTokens }) {
    this.#root = root;
    this.#maxTokens = maxTokens;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    fs.chmodSync(root, 0o700);
    removeLeftovers(root);
    this.#count = this.#names().length;
  }

  get root() {
    return this.#root;
  }

  /**
   * Stores a record: "stored" when written. For a ref that exists, only the binding is
   * compared, so the answer never depends on the stored secret: the same binding is
   * "same" and changes nothing; another binding is a conflict. A broken file is
   * replaced. Synchronous from the room check to the write. Kind oauth is stored as
   * version 2 with generation 1 and state ok (given ones are ignored); its binding is
   * the OAuth binding, and oauth over another kind or the reverse is a conflict.
   */
  put(record) {
    const stored =
      record?.kind === OAUTH_KIND ? newOAuthRecord(record) : tokenRecord(record);
    if (!stored) throw invalid();
    const target = this.#file(stored.ref);
    const present = this.get(stored.ref);
    if (present) {
      if (!samePut(present, stored)) throw conflict();
      return "same";
    }
    const replacing = fs.existsSync(target);
    if (!replacing && this.#count + 1 > this.#maxTokens) throw limit();
    this.#write(target, recordText(stored));
    if (!replacing) this.#count += 1;
    return "stored";
  }

  /**
   * The full record, secret included, or null when absent or broken. Any read error
   * other than a missing file throws: a record that cannot be read now is not absent,
   * and a put must not replace it.
   */
  get(ref) {
    if (!validRef(ref)) return null;
    let text;
    try {
      text = fs.readFileSync(this.#file(ref), "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    return parseTokenRecord(text, ref);
  }

  /**
   * The daemon's own rewrite of an oauth record's tokens, generation and state; the
   * binding stays the stored one. False when `ref` holds no usable oauth record (it was
   * removed meanwhile): nothing is created. A lower generation, or values outside the
   * rules, throw VAULT_TOKEN_INVALID.
   */
  rewrite(ref, { access, refresh, expiresAt, generation, state }) {
    const present = this.get(ref);
    if (!present || present.kind !== OAUTH_KIND) return false;
    const next = oauthRecord({
      ...present,
      access,
      refresh,
      expiresAt,
      generation,
      state,
    });
    if (!next || next.generation < present.generation) throw invalid();
    this.#write(this.#file(ref), recordText(next));
    return true;
  }

  /** The usable records without secrets, sorted by ref; one that cannot be read is left out. */
  list() {
    const entries = [];
    for (const ref of this.#names().sort()) {
      let record = null;
      try {
        record = this.get(ref);
      } catch {
        // Left out of this list only.
      }
      if (record) {
        const { secret: _secret, access: _access, refresh: _refresh, ...rest } = record;
        entries.push(rest);
      }
    }
    return entries;
  }

  /** Removes one record; true when a file was removed. */
  remove(ref) {
    if (!validRef(ref)) throw invalid();
    try {
      fs.unlinkSync(this.#file(ref));
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
    this.#count -= 1;
    fsyncFolder(this.#root);
    return true;
  }

  /** Record files by name: a broken file counts until a put replaces it. */
  count() {
    return this.#count;
  }

  #file(ref) {
    return path.join(this.#root, `${ref}.json`);
  }

  #names() {
    const names = [];
    for (const name of readNames(this.#root)) {
      const match = recordName.exec(name);
      if (match && validRef(match[1])) names.push(match[1]);
    }
    return names;
  }

  // Temp file, fsync, rename, fsync of the folder.
  #write(target, text) {
    fs.chmodSync(this.#root, 0o700);
    const temp = path.join(this.#root, `.tmp-${randomBytes(8).toString("hex")}`);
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
    fsyncFolder(this.#root);
  }
}
