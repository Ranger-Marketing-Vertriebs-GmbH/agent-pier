import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { collectItems, terminalWaitItems } from "./inbox-sources.js";
import { countItems, itemsSignature, sortItems } from "./inbox-items.js";
import { itemHistory } from "./inbox-history.js";

// Reports a source that cannot be read once per process; the other sources still show.
function reportOnce() {
  const reported = new Set();
  return (error, source = "inbox") => {
    if (reported.has(source)) return;
    reported.add(source);
    console.error(
      `AgentPier could not read ${source} for the inbox: ${error?.code || "unknown error"}`,
    );
  };
}

/**
 * Everything waiting for the owner, merged from the native CLI requests, waits in a
 * CLI's own terminal, pipeline gates, agent approvals and team proposals. The inbox
 * only reads: answers go through each source's own endpoint. Every change of the
 * waiting set raises the revision and is announced to subscribers (the live `inbox`
 * topic) as counts and revision.
 * Sources announce changes through changed(); a timer catches what they do not
 * announce (expiry, a request's delivery state) while anyone listens.
 */
export class OwnerInbox {
  constructor({
    services,
    now = Date.now,
    intervalMs = 2000,
    debounceMs = 100,
    maxAgeMs = 1000,
    onError = reportOnce(),
  }) {
    Object.assign(this, { services, now, intervalMs, debounceMs, maxAgeMs, onError });
    this.events = new EventEmitter();
    this.events.setMaxListeners(0);
    // Revisions count from one per process; the instance tells clients a restart
    // started a new count.
    this.instance = randomUUID();
    this.revision = 0;
    this.signature = null;
    this.current = null;
    this.computedAt = 0;
    this.dirty = true;
    // Sessions whose CLI reported activity since the last computation, and the
    // running sessions that computation listed.
    this.touched = new Set();
    this.sessions = new Map();
    this.watchAssistants();
    // A CLI's own activity report can start or end a wait in its terminal
    // (inbox-sources.js terminal waits); the timer catches what only the screen shows.
    this.unwatchActivity = services.chatEvents?.subscribeAll?.((event) => {
      if (event?.type === "native-activity") this.activityChanged(event.sessionId);
    });
  }
  /** The agent service can be created and replaced at runtime; follow the current one. */
  watchAssistants() {
    const events = this.services.assistants?.events;
    if (events === this.assistantEvents) return;
    this.unwatch?.();
    this.assistantEvents = events;
    this.unwatch = events?.subscribe
      ? events.subscribe((event) => {
          if (event?.type === "change") this.changed();
        })
      : null;
  }
  /**
   * A source changed: recompute soon when someone listens, else on the next read. A
   * change of `sessionId` (a request, an activity report) also reads its activity
   * again rather than from the reading cache.
   */
  changed(sessionId) {
    if (sessionId) this.services.activity?.invalidate?.(sessionId);
    this.dirty = true;
    this.soon();
  }
  /**
   * A running session's CLI reported activity: only its wait in the terminal can
   * have changed, so only that is read again (computeTouched), not every source. A
   * session the last computation did not list as running is computed in full.
   */
  activityChanged(sessionId) {
    if (!this.sessions.has(sessionId)) return this.changed(sessionId);
    this.services.activity?.invalidate?.(sessionId);
    this.touched.add(sessionId);
    this.soon();
  }
  /** Recompute after the debounce when someone listens, else on the next read. */
  soon() {
    if (this.closed || !this.events.listenerCount("change") || this.debounce) return;
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.refresh().catch((error) => this.onError(error));
    }, this.debounceMs);
    this.debounce.unref?.();
  }
  async snapshot() {
    // A read during a computation shares it; only a change asks for another one.
    if (this.running) return this.running;
    if (this.current && !this.dirty && this.now() - this.computedAt < this.maxAgeMs) {
      if (!this.touched.size) return this.current;
    } else this.dirty = true;
    return this.refresh();
  }
  async summary() {
    const { instance, revision, counts } = await this.snapshot();
    return { instance, revision, counts };
  }
  refresh() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        // A change of one session's activity alone reads only its terminal wait.
        if (this.dirty || !this.current || !this.touched.size) {
          this.dirty = false;
          this.touched.clear();
          await this.compute();
        } else {
          const touched = [...this.touched];
          this.touched.clear();
          await this.computeTouched(touched);
        }
      } while (this.again && !this.closed);
      return this.current;
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }
  async compute() {
    this.watchAssistants();
    const now = this.now();
    let sessions = null;
    const items = await collectItems(this.services, {
      now,
      onError: (source, error) => this.onError(error, source),
      onSessions: (running) => (sessions = running),
    });
    // A failed listing keeps the sessions known before.
    if (sessions) this.sessions = sessions;
    this.publish(items, now);
    // Only a full computation is as fresh as its time (snapshot's maxAgeMs).
    this.computedAt = now;
  }
  /**
   * The last computation with the terminal waits of `ids` read again; the other
   * sources stay as they were read. A session that is no longer listed as running,
   * or a failure, computes everything.
   */
  async computeTouched(ids) {
    const now = this.now();
    let items = this.current.items;
    try {
      const asking = new Set(
        (this.services.requests?.listAll?.() || []).map((entry) => entry.sessionId),
      );
      for (const id of ids) {
        const session = this.sessions.get(id);
        if (!session) return this.compute();
        const waits = await terminalWaitItems(this.services.activity, [session], asking);
        items = [
          ...items.filter((item) => !(item.type === "terminal" && item.id === id)),
          ...waits,
        ];
      }
    } catch (error) {
      this.onError(error, "terminal waits");
      return this.compute();
    }
    this.publish(items, now);
  }
  /** Stores the items and announces them when the waiting set changed. */
  publish(unsorted, now) {
    const items = sortItems(unsorted, now);
    const signature = itemsSignature(items);
    const changed = signature !== this.signature;
    if (changed) {
      this.revision++;
      this.signature = signature;
    }
    this.current = {
      instance: this.instance,
      revision: this.revision,
      counts: countItems(items),
      items,
    };
    if (changed)
      this.events.emit("change", {
        type: "inbox",
        instance: this.instance,
        revision: this.current.revision,
        counts: this.current.counts,
      });
  }
  /** Calls `listener(event)` on every change; the timer runs while anyone listens. */
  subscribe(listener) {
    this.events.on("change", listener);
    if (!this.timer && this.intervalMs > 0) {
      // The timer reads every source: it is there for what none announces.
      this.timer = setInterval(() => {
        this.dirty = true;
        this.refresh().catch((error) => this.onError(error));
      }, this.intervalMs);
      this.timer.unref?.();
    }
    return () => {
      this.events.off("change", listener);
      if (!this.events.listenerCount("change")) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  }
  /**
   * One item by its stable address: still waiting, recently done (from the audit log,
   * for a day), or no longer waiting.
   */
  async status(type, id) {
    const { items } = await this.snapshot();
    const item = items.find((i) => i.type === type && i.id === id);
    if (item) return { state: "pending", item };
    return itemHistory(this.services.audit, type, id, this.now());
  }
  close() {
    this.closed = true;
    clearTimeout(this.debounce);
    clearInterval(this.timer);
    this.timer = null;
    this.unwatch?.();
    this.unwatchActivity?.();
    this.events.emit("close");
    this.events.removeAllListeners();
  }
}
