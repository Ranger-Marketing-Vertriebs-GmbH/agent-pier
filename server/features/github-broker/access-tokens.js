// Access tokens of the GitHub broker: a random token per holder (a session, an agent, an
// MCP endpoint or the server itself) that proves who calls and lists the connections the
// holder may use. They are not GitHub secrets. The file is JSON, mode 0600, rewritten
// atomically on every change; lookups go through a map keyed by the SHA-256 of the token.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const digest = (token) => crypto.createHash("sha256").update(token).digest("hex");

export class AccessTokens {
  #file;
  #log;
  #byHolder = new Map(); // holder -> { token, grants }
  #byDigest = new Map(); // sha256(token) -> holder

  constructor({ file, log = console }) {
    this.#file = file;
    this.#log = log;
    this.#load();
  }

  #load() {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.#file, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") this.#setAside();
      return;
    }
    for (const [holder, entry] of Object.entries(data?.holders ?? {})) {
      if (typeof entry?.token !== "string" || !entry.grants) continue;
      this.#byHolder.set(holder, { token: entry.token, grants: entry.grants });
      this.#byDigest.set(digest(entry.token), holder);
    }
  }

  // A file that cannot be read is kept as <file>.damaged, never silently dropped.
  #setAside() {
    const aside = `${this.#file}.damaged`;
    try {
      fs.renameSync(this.#file, aside);
      fs.chmodSync(aside, 0o600);
      this.#log?.warn?.(`GitHub broker access-token file was damaged; kept as ${aside}`);
    } catch {
      this.#log?.warn?.(
        "GitHub broker access-token file is damaged and could not be set aside",
      );
    }
  }

  #save() {
    const holders = {};
    for (const [holder, entry] of this.#byHolder) holders[holder] = entry;
    const temp = `${this.#file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(this.#file), { recursive: true });
    fs.writeFileSync(temp, `${JSON.stringify({ version: 1, holders })}\n`, {
      mode: 0o600,
    });
    fs.chmodSync(temp, 0o600);
    fs.renameSync(temp, this.#file);
  }

  /**
   * The holder's token (new on first use); its grants are replaced. Grants deeply equal
   * to the holder's write nothing (the agents' MCP inputs issue at every compile).
   */
  issue(holder, grants) {
    const current = this.#byHolder.get(holder);
    if (current && isDeepStrictEqual(current.grants, grants)) return current.token;
    const token = current?.token ?? crypto.randomBytes(32).toString("base64url");
    this.#byHolder.set(holder, { token, grants: structuredClone(grants) });
    this.#byDigest.set(digest(token), holder);
    this.#save();
    return token;
  }

  /** `{ holder, grants }` of a token, or null. */
  resolve(token) {
    if (typeof token !== "string" || !token) return null;
    const holder = this.#byDigest.get(digest(token));
    if (holder === undefined) return null;
    return { holder, grants: structuredClone(this.#byHolder.get(holder).grants) };
  }

  /** The holder's token, or null. */
  token(holder) {
    return this.#byHolder.get(holder)?.token ?? null;
  }

  revoke(holder) {
    const current = this.#byHolder.get(holder);
    if (!current) return false;
    this.#byHolder.delete(holder);
    this.#byDigest.delete(digest(current.token));
    this.#save();
    return true;
  }

  /** Drops every holder `keep` rejects; returns how many went. */
  retain(keep) {
    let dropped = 0;
    try {
      for (const [holder, current] of [...this.#byHolder]) {
        if (keep(holder)) continue;
        this.#byHolder.delete(holder);
        this.#byDigest.delete(digest(current.token));
        dropped += 1;
      }
    } finally {
      if (dropped) this.#save();
    }
    return dropped;
  }

  holders() {
    return [...this.#byHolder.keys()];
  }
}
