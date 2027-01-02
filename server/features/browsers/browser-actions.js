import path from "node:path";
import { dialogActions } from "./browser-dialogs.js";
import { dragActions } from "./browser-drag.js";
import { CLEAR_LIMITS, editActions } from "./browser-edit.js";
import { FILE_DIALOG_LIMITS, pageActions } from "./browser-page-actions.js";
import {
  dragTurn,
  fileDialogs,
  TAB_LIMITS,
  interceptDrags,
  lastQuietClick,
  pagesOf,
  quietClick,
  refusal,
  tabsWithin,
} from "./browser-page.js";
import { SCROLL_LIMITS, scrollActions } from "./browser-scroll.js";
import { SNAPSHOT_LIMITS } from "./browser-snapshot.js";
import { tabActions } from "./browser-tab-actions.js";
import { TEXT_LIMITS, textActions } from "./browser-text.js";
import { WAIT_RULES, waitActions } from "./browser-wait.js";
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
 * neither take the lease nor start the browser; a start that fails frees a lease the
 * call took. Once a call ended (its deadline, its caller gone), it sends nothing more
 * to the browser (no command to a page waits past the deadline either), but for giving
 * back the page's objects it held and for the cleanup of a `drag`: cancelling an HTML5 drag it did not
 * drop, releasing the mouse button it still holds and turning off the drag
 * interception it turned on. Drags in one browser run one at a time. While the owner holds a
 * browser, `list` names no tab of it.
 *
 * The element numbers of a session's last snapshot of a browser are remembered (at
 * most `limits.snapshots` sessions and browsers, the oldest forgotten first) with
 * the tab they are of. They are forgotten when the browser stops for any reason, and
 * so is its lease: a number from before is BROWSER_ELEMENT_STALE, as is one that is
 * not in the last snapshot.
 *
 * A refusal carries a stable code, its status and at most `retryAfterMs` or a short
 * `detail` of AgentPier's own; what Chromium said is never passed on. Of what a page
 * said, a detail carries two bounded things only, quoted and named as page data: the
 * role and name of the element a click landed on when no file dialog opened
 * (BROWSER_NOT_FILE_INPUT, browser-hit.js), and the text of a dialog the page shows
 * (BROWSER_DIALOG_OPEN, browser-dialogs.js). Nothing of a page is logged.
 */
export const ACTION_LIMITS = Object.freeze({
  snapshot: SNAPSHOT_LIMITS,
  screenshot: SCREENSHOT_LIMITS,
  text: TEXT_LIMITS,
  scroll: SCROLL_LIMITS,
  tab: TAB_LIMITS,
  clear: CLEAR_LIMITS,
  wait: WAIT_RULES,
  fileDialog: FILE_DIALOG_LIMITS,
  snapshots: 200,
});
const handlers = Object.freeze({
  ...pageActions,
  ...editActions,
  ...textActions,
  ...scrollActions,
  ...waitActions,
  ...dialogActions,
  ...dragActions,
  ...tabActions,
});
const known = new Set(BROWSER_CODES);
const takeoverLink = (id) => ({
  link: `/browsers/${id}/live?take=1`,
  markdown: `[Take over the browser](agentpier:browser-takeover/${id})`,
});

// The refusal `error` stands for, built anew: only its code and AgentPier's extras.
// `target` whose every method first checks that the call still runs: once its deadline
// passed or its caller is gone, nothing more reaches the browser.
function guarded(target, signal) {
  return new Proxy(target, {
    get(object, name) {
      const value = Reflect.get(object, name);
      if (typeof value !== "function") return value;
      return (...args) => {
        if (signal.aborted) throw signal.reason ?? refusal("BROWSER_CALL_CANCELLED");
        return value.apply(object, args);
      };
    },
  });
}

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
    // The platform the browsers run on (they run on AgentPier's host).
    platform = process.platform,
  }) {
    Object.assign(this, {
      store,
      grants,
      lease,
      processes,
      limits,
      callTimeoutMs,
      lookup,
      platform,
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
  async #element(caller, browserId, pipe, n, scope) {
    const saved = this.snapshots.get(this.#key(caller, browserId));
    const backendNodeId = saved?.pipe === pipe ? saved.targets.get(n) : undefined;
    if (!Number.isInteger(backendNodeId)) throw refusal("BROWSER_ELEMENT_STALE");
    let page;
    try {
      page = await pagesOf(pipe).page(saved.targetId, scope);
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
      if (pipe && !this.lease.held(browser.id)) {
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

  async #perform(action, input, caller, context, signal, until) {
    if (action === "list") return this.#list(caller);
    const browser = await this.#browser(caller, input.browser);
    if (action === "request_takeover") {
      this.lease.request(browser.id, caller.id, input.reason ?? "");
      return takeoverLink(browser.id);
    }
    const held = this.lease.holder(browser.id) === caller.id;
    this.lease.acquire(browser.id, caller.id);
    const process = this.processes(browser.id);
    this.#watch(process, browser.id);
    let pipe;
    try {
      pipe = await process.start();
    } catch (error) {
      if (!held) this.lease.release(browser.id, caller.id);
      throw error;
    }
    process.touch();
    this.store.touch(browser.id);
    if (signal.aborted) throw refusal("BROWSER_CALL_CANCELLED");
    pagesOf(pipe).limits = this.limits.tab ?? TAB_LIMITS;
    pagesOf(pipe).tabOf = (sessionId) => process.guard?.tabOf(sessionId) ?? null;
    pagesOf(pipe).dialogs = process.dialogs ?? null;
    // No command to a page waits past the call's deadline.
    const scope = { signal, until };
    const tabs = guarded(tabsWithin(pagesOf(pipe), scope), signal);
    const call = {
      browser,
      pipe: guarded(pipe, signal),
      // Unguarded: its `stop()` must run after the call ended too.
      fileDialogs: (tab) =>
        fileDialogs(pipe, { tab, tabOf: (id) => process.guard?.tabOf(id) ?? null }),
      // Unguarded too: its `stop()` cleans the drag up after the call ended.
      interceptDrags: (sessionId) => interceptDrags(pipe, sessionId),
      dragTurn: () => dragTurn(pipe, signal),
      // The requests of this run's tabs (browser-requests.js).
      requests: process.requests ?? null,
      // The dialogs its pages show (browser-dialogs.js).
      dialogs: process.dialogs ?? null,
      quietClick: (tab, at) => quietClick(pipe, tab, at),
      lastQuietClick: (tab) => lastQuietClick(pipe, tab),
      signal,
      limits: this.limits,
      lookup: this.lookup,
      platform: this.platform,
      protectedRoots: this.protectedRoots,
      area: async () => (await context.area?.()) || null,
      tabs: () => tabs,
      tab: () => tabs.currentTab(),
      page: async (tab) => guarded(await tabs.page(tab.targetId), signal),
      element: async (n) => {
        const found = await this.#element(caller, browser.id, pipe, n, scope);
        return { ...found, page: guarded(found.page, signal) };
      },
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
    const abort = () => controller.abort(refusal("BROWSER_CALL_CANCELLED"));
    context.signal?.addEventListener("abort", abort, { once: true });
    let timer;
    const until = Date.now() + this.callTimeoutMs;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(refusal("BROWSER_CALL_TIMEOUT"));
        controller.abort(refusal("BROWSER_CALL_TIMEOUT"));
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
      this.#perform(action, parsed.data, caller, context, controller.signal, until),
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
