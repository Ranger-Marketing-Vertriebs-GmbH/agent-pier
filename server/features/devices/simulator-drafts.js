/*
 * What the simulator source (simulator-source.js) knows of simulators between a
 * create and the Mac's list:
 *
 * - A simulator just created counts as there (`fresh(udid)`) until the Mac's
 *   first list names it, at most FRESH_MS, so its record never shows missing for a
 *   moment.
 * - A record whose create got no answer (a timeout, a link that ended) may name a
 *   simulator the Mac made all the same; it stays as a draft without a udid, and
 *   so does one AgentPier's restart left between the record and the answer. At
 *   every list of its Mac (`listed(bridgeId)`), a draft no create works on
 *   (`hooks.creating(id)`) takes the udid of a simulator the Mac says it created,
 *   with the draft's name for simctl and its device type, that no record holds;
 *   one without such a simulator goes once its create's time is up (`createMs`
 *   from its record's `createdAt`, the Mac's budget for it and a margin), never
 *   earlier. `hooks.settle(id, udid | null)` (DeviceService#settleDraft) does it.
 */
const FRESH_MS = 30_000;

/**
 * A name simctl takes for `name` (client/ios/ios-guards.js checkCreate: it begins
 * with a letter or digit, 64 UTF-16 units at most), cut at whole characters.
 */
export function macName(name) {
  const chars = [...(/^[A-Za-z0-9]/.test(name) ? name : `AgentPier ${name}`)];
  while (chars.join("").length > 64) chars.pop();
  return chars.join("");
}

export class SimulatorDrafts {
  /**
   * `records(bridgeId)`: the simulator records of a bridge; `list(bridgeId)`: what
   * its Mac lists on the current link, or null before the link's first list.
   */
  constructor({ createMs, records, list, now = Date.now }) {
    Object.assign(this, { createMs, records, list, now });
    this.hooks = { creating: () => false, settle: () => {} };
    // udid -> until when it counts as there.
    this.recent = new Map();
    // Record id -> the timer that settles its draft once its create's time is up.
    this.timers = new Map();
  }

  /** Simulator `udid` was just created. */
  created(udid) {
    this.recent.set(udid, this.now() + FRESH_MS);
  }

  /** Whether simulator `udid` was just created and no list named it yet. */
  fresh(udid) {
    return (this.recent.get(udid) ?? 0) > this.now();
  }

  /** A new list of bridge `bridgeId`'s Mac. */
  listed(bridgeId) {
    const list = this.list(bridgeId);
    if (!list) return;
    for (const entry of list) this.recent.delete(entry.udid);
    for (const [udid, until] of this.recent)
      if (until <= this.now()) this.recent.delete(udid);
    this.#settle(bridgeId, list);
  }

  #settle(bridgeId, list) {
    const records = this.records(bridgeId);
    const held = new Set(records.map((record) => record.bridge.identity));
    for (const record of records) {
      if (record.bridge.identity !== null || this.hooks.creating(record.id)) continue;
      const match = list.find(
        (entry) =>
          entry.created &&
          !held.has(entry.udid) &&
          entry.name === macName(record.name) &&
          entry.deviceType.id === record.model,
      );
      const due = (record.createdAt ?? 0) + this.createMs;
      if (match) held.add(match.udid);
      else if (this.now() < due) {
        this.#later(bridgeId, record.id, due);
        continue;
      }
      clearTimeout(this.timers.get(record.id));
      this.timers.delete(record.id);
      try {
        this.hooks.settle(record.id, match?.udid ?? null);
      } catch {
        // The next list tries again.
      }
    }
  }

  // A draft whose time is not up is looked at again then, list or not.
  #later(bridgeId, id, due) {
    if (this.timers.has(id)) return;
    const timer = setTimeout(
      () => {
        this.timers.delete(id);
        this.listed(bridgeId);
      },
      Math.max(0, due - this.now()) + 1000,
    );
    timer.unref?.();
    this.timers.set(id, timer);
  }

  close() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
