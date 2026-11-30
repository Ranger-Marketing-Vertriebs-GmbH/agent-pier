/*
 * One session drives a browser at a time (the lease), and the owner's takeover beats
 * every lease. Pure state: no services, no timers. The lease runs `leaseMs` after the
 * holder's last call. Whoever holds it, or asked the owner for the browser
 * (`request`), is told once through `onNote({ browserId, sessionIds, kind })` when the
 * owner takes the browser (`taken`) and when it is handed back (`returned`); a
 * throwing `onNote` never breaks the state.
 */
const refusal = (code, extra = {}) => Object.assign(Error(code), { code, ...extra });

export class BrowserLease {
  constructor({ now = Date.now, leaseMs = 5 * 60_000, onNote = () => {} } = {}) {
    this.now = now;
    this.leaseMs = leaseMs;
    this.onNote = onNote;
    /** browserId -> { sessionId, until } */
    this.leases = new Map();
    /** browserIds the owner holds -> sessionIds noted at takeover */
    this.owned = new Map();
    /** browserId -> Map(sessionId -> { sessionId, reason, at }) */
    this.asked = new Map();
  }

  /** Gives `sessionId` the browser or extends its lease; refuses everyone else. */
  acquire(browserId, sessionId) {
    if (this.owned.has(browserId)) throw refusal("BROWSER_HELD");
    const current = this.leases.get(browserId);
    const time = this.now();
    if (current && current.sessionId !== sessionId && current.until > time)
      throw refusal("BROWSER_BUSY", { retryAfterMs: current.until - time });
    this.leases.set(browserId, { sessionId, until: time + this.leaseMs });
  }

  holder(browserId) {
    const current = this.leases.get(browserId);
    if (!current) return null;
    if (current.until <= this.now()) {
      this.leases.delete(browserId);
      return null;
    }
    return current.sessionId;
  }

  release(browserId, sessionId) {
    if (this.leases.get(browserId)?.sessionId === sessionId)
      this.leases.delete(browserId);
  }

  /** Frees every browser `sessionId` holds, at once (the session stopped or went). */
  releaseSession(sessionId) {
    for (const [browserId, lease] of this.leases)
      if (lease.sessionId === sessionId) this.leases.delete(browserId);
  }

  request(browserId, sessionId, reason) {
    const list = this.asked.get(browserId) ?? new Map();
    list.set(sessionId, { sessionId, reason, at: this.now() });
    this.asked.set(browserId, list);
  }

  requests(browserId) {
    return [...(this.asked.get(browserId)?.values() ?? [])].sort((a, b) =>
      a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0,
    );
  }

  dismiss(browserId) {
    this.asked.delete(browserId);
  }

  /** Marks the owner's hold, which beats the lease, and notes holder and requesters. */
  ownerTake(browserId) {
    if (this.owned.has(browserId)) return;
    const holder = this.holder(browserId);
    this.leases.delete(browserId);
    const ids = new Set(this.requests(browserId).map((r) => r.sessionId));
    if (holder) ids.add(holder);
    this.owned.set(browserId, ids);
    this.note(browserId, ids, "taken");
  }

  /** Ends the owner's hold and notes everyone told at the takeover and who asked since. */
  ownerHandBack(browserId) {
    const told = this.owned.get(browserId);
    if (!told) return;
    this.owned.delete(browserId);
    const ids = new Set(told);
    for (const r of this.requests(browserId)) ids.add(r.sessionId);
    this.dismiss(browserId);
    this.note(browserId, ids, "returned");
  }

  note(browserId, ids, kind) {
    if (!ids.size) return;
    try {
      this.onNote({ browserId, sessionIds: [...ids], kind });
    } catch {
      // A listener's failure is not the lease's.
    }
  }
}
