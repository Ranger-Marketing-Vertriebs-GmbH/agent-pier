import { createHash, randomBytes, randomInt } from "node:crypto";
import { AuthThrottle } from "../../http/hook-endpoint.js";
import { bridgeName } from "./bridge-store.js";

/*
 * Pairing codes and claims of device bridges.
 *
 * The owner makes a code (`createCode`); the computer claims it once with its
 * name (`claim`) and gets its token. A code is 8 characters from an alphabet
 * without look-alikes, valid 10 minutes, single use; several may be open at once
 * and a new one leaves the older ones valid. Codes live in memory only, as their
 * SHA-256: after a restart none is open any more, which the pairing dialog shows.
 * `openCodes` lists each by its id (`p-<8 hex>`) with its expiry and, once claimed,
 * the bridge that claimed it, for 10 minutes after the claim; never the code.
 *
 * A wrong code names no code, so failures are counted per source instead (10 in 10
 * minutes block that source before its code is looked at) and in all (while 100
 * failed in 10 minutes, every wrong code is refused as limited, but a valid,
 * unclaimed one still pairs). Both answer DEVICE_BRIDGE_RATE_LIMITED (429,
 * `retryAfterMs`) and neither ever invalidates an open code.
 *
 * `replaces` is the token the computer held before. When it still names a bridge,
 * that bridge keeps its id (and so its phones and their grants) under the new
 * token; otherwise a new bridge is made.
 */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
const CODE_MS = 10 * 60_000;
const CLAIMED_MS = 10 * 60_000;
const WINDOW_MS = 10 * 60_000;

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const refusal = (code, status, extra = {}) =>
  Object.assign(Error(code), { code, status, ...extra });

/** What the owner typed, as a code: upper case, without blanks and dashes. */
export function normalizeCode(value) {
  if (typeof value !== "string" || value.length > 64) return null;
  const code = value.replace(/[\s-]+/g, "").toUpperCase();
  return code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c))
    ? code
    : null;
}

export const tokenHash = (token) => sha256(token);

export class BridgePairing {
  #codes = new Map();
  #timer = null;
  constructor({
    store,
    now = Date.now,
    random = randomBytes,
    pick = randomInt,
    timers = globalThis,
    changed = () => {},
    perSource = 10,
    inAll = 100,
  }) {
    Object.assign(this, { store, now, random, pick, timers, changed });
    this.sources = new AuthThrottle({ now, limit: perSource, windowMs: WINDOW_MS });
    this.all = new AuthThrottle({ now, limit: inAll, windowMs: WINDOW_MS });
  }

  createCode() {
    this.#prune();
    let code;
    do
      code = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[this.pick(32)]).join(
        "",
      );
    while (this.#codes.has(sha256(code)));
    let id;
    do id = `p-${Buffer.from(this.random(4)).toString("hex").slice(0, 8)}`;
    while ([...this.#codes.values()].some((entry) => entry.id === id));
    const expiresAt = this.now() + CODE_MS;
    this.#codes.set(sha256(code), { id, expiresAt, claimedBy: null, claimedAt: null });
    this.#arm();
    this.changed();
    return { id, code, expiresAt };
  }

  /** The open codes for the owner's view: id, expiry and who claimed it. */
  openCodes() {
    this.#prune();
    return [...this.#codes.values()]
      .sort((a, b) => a.expiresAt - b.expiresAt || a.id.localeCompare(b.id))
      .map(({ id, expiresAt, claimedBy }) => ({ id, expiresAt, claimedBy }));
  }

  /**
   * Claims `code` for a computer named `name` from `source` (a sourceKey) and
   * returns `{ token, bridgeId, replaced }`. Throws DEVICE_BRIDGE_NAME_INVALID (400),
   * DEVICE_BRIDGE_CODE_INVALID (400) or DEVICE_BRIDGE_RATE_LIMITED (429).
   */
  claim({ code, name, replaces, source, origin }) {
    const limited = (wait) =>
      refusal("DEVICE_BRIDGE_RATE_LIMITED", 429, { retryAfterMs: wait });
    const waitHere = this.sources.blocked(source);
    if (waitHere > 0) throw limited(waitHere);
    const named = bridgeName(name);
    this.#prune();
    const typed = normalizeCode(code);
    const key = typed && sha256(typed);
    const entry = key && this.#codes.get(key);
    if (!entry || entry.claimedBy) {
      // While the window of all failures is full, a wrong code is refused as
      // limited; a right one still pairs, so a flood never locks the owner out.
      const waitAll = this.all.blocked("all");
      this.sources.fail(source);
      this.all.fail("all");
      if (waitAll > 0) throw limited(waitAll);
      throw refusal("DEVICE_BRIDGE_CODE_INVALID", 400);
    }
    const token = randomBytes(32).toString("base64url");
    const previous =
      typeof replaces === "string" && replaces
        ? this.store.byTokenHash(sha256(replaces))
        : null;
    const bridge = previous
      ? this.store.replace(previous.id, { tokenHash: sha256(token), name: named, origin })
      : this.store.create({ name: named, tokenHash: sha256(token), origin });
    entry.claimedBy = bridge.id;
    entry.claimedAt = this.now();
    this.#arm();
    this.changed();
    return { token, bridgeId: bridge.id, replaced: !!previous };
  }

  close() {
    if (this.#timer) this.timers.clearTimeout(this.#timer);
    this.#timer = null;
  }

  #until(entry) {
    return entry.claimedBy ? entry.claimedAt + CLAIMED_MS : entry.expiresAt;
  }

  // Drops what ran out; says whether anything went.
  #prune() {
    const now = this.now();
    let dropped = false;
    for (const [key, entry] of this.#codes)
      if (this.#until(entry) <= now) {
        this.#codes.delete(key);
        dropped = true;
      }
    return dropped;
  }

  // One timer, at the next moment a code runs out, so the topic follows.
  #arm() {
    this.close();
    const next = Math.min(
      ...[...this.#codes.values()].map((entry) => this.#until(entry)),
    );
    if (!Number.isFinite(next)) return;
    this.#timer = this.timers.setTimeout(
      () => {
        this.#timer = null;
        if (this.#prune()) this.changed();
        this.#arm();
      },
      Math.max(0, next - this.now()),
    );
    this.#timer?.unref?.();
  }
}
