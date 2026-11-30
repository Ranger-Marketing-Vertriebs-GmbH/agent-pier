import path from "node:path";
import { pageActions } from "./browser-page-actions.js";
import { pagesOf, refusal } from "./browser-page.js";
import { SNAPSHOT_LIMITS } from "./browser-snapshot.js";
import { tabActions } from "./browser-tab-actions.js";
import { BROWSER_CODES } from "./browser-tool-messages.js";
import {
  BROWSER_ACTIONS,
  SCREENSHOT_LIMITS,
  actionSchemas,
} from "./browser-tool-schemas.js";

export { BROWSER_ACTIONS };

/*
 * What a coding session does with a browser the owner gave it, as one set of
 * actions independent of how the session reached AgentPier (browser-mcp.js offers
 * them as tools):
 *
 *   run(action, input, { caller, area, signal })
 *
 * - `caller`: `{ kind: "session", id, name }`; only a session may use browsers.
 * - `area()`: the session's working folder as it was given (`{ path, dev, ino }`,
 *   host-area.js), for files to upload; null when it has none.
 * - `signal`: aborts the call when the caller is gone (BROWSER_CALL_CANCELLED).
 *
 * Every call: the input is checked against its schema (BROWSER_INPUT_INVALID); the
 * browser, by id or name, must be one of the session's effective browsers and still
 * exist (BROWSER_NOT_FOUND otherwise); the session takes the browser's lease
 * (BROWSER_BUSY, BROWSER_HELD); the browser is started when it is not running
 * (BROWSER_NO_APP, BROWSER_START_FAILED) and its idle stop starts over. A call ends
 * after `callTimeoutMs` with BROWSER_CALL_TIMEOUT. `list` and `request_takeover`
 * neither take the lease nor start the browser.
 *
 * The element numbers of a session's last snapshot of a browser are remembered (at
 * most `limits.snapshots` sessions and browsers, the oldest forgotten first) with
 * the tab they are of. They are forgotten when the browser stops for any reason, and
 * so is its lease: a number from before is BROWSER_ELEMENT_STALE, as is one that is
 * not in the last snapshot.
 *
 * A refusal carries a stable code, its status and at most `retryAfterMs` or a short
 * `detail` of AgentPier's own; what Chromium or a page said is never passed on.
 * Nothing of a page is logged.
 */
export const ACTION_LIMITS = Object.freeze({
  snapshot: SNAPSHOT_LIMITS,
  screenshot: SCREENSHOT_LIMITS,
  snapshots: 200,
});
const handlers = Object.freeze({ ...pageActions, ...tabActions });
const known = new Set(BROWSER_CODES);
const takeoverLink = (id) => ({
  link: `/browsers/${id}/live?take=1`,
  markdown: `[Take over the browser](agentpier:browser-takeover/${id})`,
});

// The refusal `error` stands for, built anew: only its code and AgentPier's extras.
function normalized(error) {
  const code = error?.code;
  if (!known.has(code)) return refusal("BROWSER_CDP_FAILED");
  return refusal(code, {
    ...(Number.isFinite(error.retryAfterMs) && { retryAfterMs: error.retryAfterMs }),
    ...(typeof error.detail === "string" && error.detail && { detail: error.detail }),
  });
}

export class BrowserActions {
  /**
   * `store`: BrowserStore; `grants`: SessionBrowserGrants (`effectiveFor(id)`);
   * `lease`: BrowserLease; `processes(id)`: the BrowserProcess of browser `id`;
   * `lookup`: resolves host names for `open` (tests); `protectedRoots`: folders no
   * upload may come from (AgentPier's data folder by default).
   */
  constructor({
    store,
    grants,
    lease,
    processes,
    limits = ACTION_LIMITS,
    callTimeoutMs = 60000,
    lookup,
    protectedRoots,
  }) {
    Object.assign(this, {
      store,
      grants,
      lease,
      processes,
      limits,
      callTimeoutMs,
      lookup,
    });
    this.protectedRoots =
      protectedRoots ?? (store?.root ? [path.dirname(store.root)] : []);
    // "session:<id>:<browser id>" -> { pipe, targetId, targets: Map(n -> node) }
    this.snapshots = new Map();
    this.watched = new WeakSet();
  }

  /** Forgets the numbers of browser `browserId` (it stopped, was reset or removed). */
  forget(browserId) {
    for (const key of this.snapshots.keys())
      if (key.endsWith(`:${browserId}`)) this.snapshots.delete(key);
  }

  #watch(process, browserId) {
    if (this.watched.has(process)) return;
    this.watched.add(process);
    process.on("stopped", () => {
      this.forget(browserId);
      const holder = this.lease.holder(browserId);
      if (holder) this.lease.release(browserId, holder);
    });
  }

  #key(caller, browserId) {
    return `${caller.kind}:${caller.id}:${browserId}`;
  }

  #remember(caller, browserId, pipe, targetId, targets) {
    const key = this.#key(caller, browserId);
    this.snapshots.delete(key);
    this.snapshots.set(key, {
      pipe,
      targetId,
      targets: new Map(targets.map(({ n, backendNodeId }) => [n, backendNodeId])),
    });
    while (this.snapshots.size > this.limits.snapshots)
      this.snapshots.delete(this.snapshots.keys().next().value);
  }

  // The tab and node of element `n` of the caller's last snapshot on this run.
  async #element(caller, browserId, pipe, n) {
    const saved = this.snapshots.get(this.#key(caller, browserId));
    const backendNodeId = saved?.pipe === pipe ? saved.targets.get(n) : undefined;
    if (!Number.isInteger(backendNodeId)) throw refusal("BROWSER_ELEMENT_STALE");
    let page;
    try {
      page = await pagesOf(pipe).page(saved.targetId);
    } catch (error) {
      // The tab of that snapshot was closed.
      if (error?.code === "BROWSER_CDP_FAILED") throw refusal("BROWSER_ELEMENT_STALE");
      throw error;
    }
    return { page, backendNodeId };
  }

  /** The browsers `caller` may use now: effective grants that still exist. */
  async browsersFor(caller) {
    const ids = await this.grants.effectiveFor(caller.id);
    return (Array.isArray(ids) ? ids : [])
      .map((id) => this.store.get(id))
      .filter(Boolean);
  }

  async #browser(caller, reference) {
    const mine = await this.browsersFor(caller);
    const found =
      mine.find((browser) => browser.id === reference) ??
      mine.find((browser) => browser.name === reference);
    if (!found) throw refusal("BROWSER_NOT_FOUND");
    return found;
  }

  async #list(caller) {
    const browsers = [];
    for (const browser of await this.browsersFor(caller)) {
      const pipe = this.processes(browser.id)?.pipe?.() ?? null;
      const entry = { id: browser.id, name: browser.name, running: !!pipe };
      if (pipe) {
        const tab = await pagesOf(pipe)
          .currentTab({ create: false })
          .catch(() => null);
        if (tab)
          entry.tab = {
            title: String(tab.title).slice(0, 200),
            url: String(tab.url).slice(0, 4096),
          };
      }
      browsers.push(entry);
    }
    return { browsers };
  }

  async #perform(action, input, caller, context, signal) {
    if (action === "list") return this.#list(caller);
    const browser = await this.#browser(caller, input.browser);
    if (action === "request_takeover") {
      this.lease.request(browser.id, caller.id, input.reason ?? "");
      return takeoverLink(browser.id);
    }
    this.lease.acquire(browser.id, caller.id);
    const process = this.processes(browser.id);
    this.#watch(process, browser.id);
    const pipe = await process.start();
    process.touch();
    this.store.touch(browser.id);
    if (signal.aborted) throw refusal("BROWSER_CALL_CANCELLED");
    const tabs = pagesOf(pipe);
    const call = {
      browser,
      pipe,
      signal,
      limits: this.limits,
      lookup: this.lookup,
      protectedRoots: this.protectedRoots,
      area: async () => (await context.area?.()) || null,
      tabs: () => tabs,
      tab: () => tabs.currentTab(),
      page: (tab) => tabs.page(tab.targetId),
      element: (n) => this.#element(caller, browser.id, pipe, n),
      remember: (targetId, targets) =>
        this.#remember(caller, browser.id, pipe, targetId, targets),
    };
    try {
      return await handlers[action](input, call);
    } finally {
      process.touch();
    }
  }

  /**
   * Runs `action` with `input` for the caller of `context` and resolves its result
   * (a plain object; `screenshot` answers `{ image: Buffer, mimeType, width,
   * height }`). Throws a refusal with a stable code and status.
   */
  async run(action, input, context = {}) {
    const caller = context.caller;
    if (caller?.kind !== "session" || typeof caller.id !== "string" || !caller.id)
      throw refusal("BROWSER_SESSION_INELIGIBLE");
    const schema = Object.hasOwn(actionSchemas, action) ? actionSchemas[action] : null;
    const parsed = schema?.safeParse(input ?? {});
    if (!parsed?.success) throw refusal("BROWSER_INPUT_INVALID");
    if (context.signal?.aborted) throw refusal("BROWSER_CALL_CANCELLED");
    const controller = new AbortController();
    const abort = () => controller.abort();
    context.signal?.addEventListener("abort", abort, { once: true });
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(refusal("BROWSER_CALL_TIMEOUT"));
        abort();
      }, this.callTimeoutMs);
    });
    const cancelled = new Promise((_, reject) =>
      controller.signal.addEventListener(
        "abort",
        () => reject(refusal("BROWSER_CALL_CANCELLED")),
        { once: true },
      ),
    );
    const work = Promise.resolve().then(() =>
      this.#perform(action, parsed.data, caller, context, controller.signal),
    );
    // Its end after the deadline is nobody's to hear.
    work.catch(() => {});
    cancelled.catch(() => {});
    try {
      return await Promise.race([work, late, cancelled]);
    } catch (error) {
      throw normalized(error);
    } finally {
      clearTimeout(timer);
      context.signal?.removeEventListener("abort", abort);
    }
  }
}
