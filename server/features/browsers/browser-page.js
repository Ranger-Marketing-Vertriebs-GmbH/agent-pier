/*
 * The tabs of a running session browser as the actions see them, over the browser's
 * one CDP pipe (cdp-pipe.js), which the navigation guard shares. The guard owns the
 * browser-level switches (auto-attach, Fetch, target discovery); nothing here ever
 * sends them. A tab is attached on its first use (`Target.attachToTarget`, flat) and
 * its session kept until Chromium detaches it or the tab is destroyed.
 *
 * The browser has one current tab: the one `open`, `tab_select` or the first page
 * made current, which the page actions work in.
 *
 * A tab may stop answering while the browser itself runs on. A call to a tab waits
 * the pipe's few seconds for its answer, and `TAB_LIMITS.heavyMs` for the reads that
 * take a busy page long (its accessibility tree, a screenshot, its text). A call that
 * got no answer in that time asks the browser process something cheap: when that
 * answers, the tab is the one that hangs (BROWSER_TAB_UNRESPONSIVE); a tab whose
 * renderer Chromium reported as crashed answers BROWSER_TAB_CRASHED at once, before
 * anything is sent to it.
 */
export const refusalStatus = Object.freeze({
  BROWSER_SESSION_INELIGIBLE: 403,
  BROWSER_NOT_FOUND: 404,
  BROWSER_INPUT_INVALID: 400,
  BROWSER_NAVIGATION_BLOCKED: 403,
  BROWSER_PATH_OUTSIDE: 403,
  BROWSER_FILE_NOT_FOUND: 404,
  BROWSER_CALL_TIMEOUT: 504,
  BROWSER_CDP_FAILED: 502,
  BROWSER_TAB_UNRESPONSIVE: 504,
  BROWSER_TAB_CRASHED: 502,
  BROWSER_DIALOG_OPEN: 409,
});
/**
 * How long a tab gets for a heavy read, the browser for its cheap answer, a tab for
 * its sign of life before `reload` replaces it and in `tabs`, and how many tabs
 * `tabs` asks.
 */
export const TAB_LIMITS = Object.freeze({
  heavyMs: 30000,
  browserMs: 2000,
  aliveMs: 5000,
  listedMs: 1000,
  listed: 30,
});
// The reads that take a busy page long.
const heavy = new Set(["Accessibility.getFullAXTree", "Page.captureScreenshot"]);
// What the browser process answers itself, also for a tab whose renderer is gone.
const browserSide = new Set(["Page.reload", "Page.getNavigationHistory"]);
// What still works while a page shows a dialog of its own.
const besideDialog = new Set([
  "Page.handleJavaScriptDialog",
  "Page.getNavigationHistory",
]);
/** A refusal with a stable code, its status, and only the extras given. */
export const refusal = (code, extra = {}) =>
  Object.assign(new Error(code), { code, status: refusalStatus[code] ?? 409, ...extra });

const pagesOfPipe = new WeakMap();
/** The tabs of the browser behind `pipe`, one instance per pipe. */
export function pagesOf(pipe) {
  let pages = pagesOfPipe.get(pipe);
  if (!pages) {
    pages = new PageTabs(pipe);
    pagesOfPipe.set(pipe, pages);
  }
  return pages;
}

const userTab = (info) =>
  info?.type === "page" &&
  typeof info.targetId === "string" &&
  !/^devtools:/i.test(info.url || "");

class PageTabs {
  constructor(pipe) {
    this.pipe = pipe;
    // targetId -> Promise of its sessionId; sessionId -> targetId.
    this.attached = new Map();
    this.targets = new Map();
    this.current = null;
    // Tabs whose renderer crashed, until they are reloaded or closed.
    this.crashed = new Set();
    this.limits = TAB_LIMITS;
    // The tab a session of somebody else is on (the navigation guard's), if known.
    this.tabOf = null;
    // The dialogs the browser's pages show (browser-dialogs.js), if known.
    this.dialogs = null;
    const onEvent = (method, params, sessionId) => {
      if (sessionId) {
        const targetId = this.targets.get(sessionId);
        if (targetId && method === "Inspector.targetCrashed")
          return void this.crashed.add(targetId);
        // A crashed tab that was reloaded, or shows a document again, is back, whoever
        // reloaded it (the owner in the live view) and whichever session hears of it.
        if (!this.crashed.size) return;
        const back =
          method === "Inspector.targetReloadedAfterCrash" ||
          (method === "Page.frameNavigated" && !params?.frame?.parentId);
        if (back) this.crashed.delete(targetId ?? this.tabOf?.(sessionId));
        return;
      }
      // The browser-level notices about tabs and the sessions attached here.
      if (method === "Target.targetCrashed" && typeof params?.targetId === "string")
        this.crashed.add(params.targetId);
      else if (method === "Target.detachedFromTarget") {
        const targetId = this.targets.get(params?.sessionId);
        if (targetId) this.drop(targetId);
      } else if (method === "Target.targetDestroyed") this.drop(params?.targetId, true);
    };
    pipe.on("event", onEvent);
    pipe.once("close", () => pipe.off("event", onEvent));
  }
  drop(targetId, gone = false) {
    const attaching = this.attached.get(targetId);
    this.attached.delete(targetId);
    attaching?.then(
      (sessionId) => this.targets.delete(sessionId),
      () => {},
    );
    if (gone) this.crashed.delete(targetId);
    if (gone && this.current === targetId) this.current = null;
  }
  // The refusal for a call to tab `targetId` that got no answer in its time: the tab
  // hangs when the browser process itself still answers, else the browser does.
  // `cut`: the command's wait was the rest of its call, so the call ended with it.
  async unanswered(targetId, error, scope, cut = false) {
    if (this.crashed.has(targetId)) return refusal("BROWSER_TAB_CRASHED");
    // Once the call ended, nothing more is asked of the browser.
    if (cut || over(scope)) return refusal("BROWSER_CALL_TIMEOUT");
    try {
      await this.pipe.send("Browser.getVersion", {}, undefined, {
        timeoutMs: this.limits.browserMs,
      });
    } catch (failed) {
      return failed?.code === "BROWSER_CLOSED" ? failed : error;
    }
    return refusal(
      this.crashed.has(targetId) ? "BROWSER_TAB_CRASHED" : "BROWSER_TAB_UNRESPONSIVE",
    );
  }
  /**
   * How tab `targetId` is: "crashed", "unresponsive" (no sign of life within
   * `timeoutMs`) or "ok". A tab that cannot be attached (it is gone) counts as ok.
   */
  async health(targetId, timeoutMs = this.limits.aliveMs, scope) {
    if (this.crashed.has(targetId)) return "crashed";
    try {
      const page = await this.page(targetId, scope);
      await page.send("Runtime.evaluate", { expression: "1" }, { timeoutMs });
      return "ok";
    } catch (error) {
      if (error?.code === "BROWSER_TAB_CRASHED") return "crashed";
      if (error?.code === "BROWSER_TAB_UNRESPONSIVE") return "unresponsive";
      if (error?.code === "BROWSER_CLOSED") throw error;
      return "ok";
    }
  }
  /** Tab `targetId` was reloaded after a crash: it answers again. */
  revived(targetId) {
    this.crashed.delete(targetId);
  }
  /** The browser's page tabs, `[{ targetId, title, url }]`, in Chromium's order. */
  async tabs() {
    const { targetInfos } = await this.pipe.send("Target.getTargets");
    return (Array.isArray(targetInfos) ? targetInfos : []).filter(userTab).map((t) => ({
      targetId: t.targetId,
      title: typeof t.title === "string" ? t.title : "",
      url: typeof t.url === "string" ? t.url : "",
    }));
  }
  /** The current tab; the first one when it is gone, a new blank one when none is left. */
  async currentTab({ create = true } = {}) {
    const tabs = await this.tabs();
    const found = tabs.find((tab) => tab.targetId === this.current) ?? tabs[0];
    if (found) {
      this.current = found.targetId;
      return found;
    }
    if (!create) return null;
    return this.create();
  }
  async create() {
    const { targetId } = await this.pipe.send("Target.createTarget", {
      url: "about:blank",
    });
    this.current = targetId;
    return { targetId, title: "", url: "about:blank" };
  }
  select(targetId) {
    this.current = targetId;
  }
  /**
   * The session of tab `targetId`: `{ targetId, sessionId, send(method, params), after }`.
   * `scope`: `{ signal, until }` of the call it is for: no command waits past the
   * call's deadline (`until`, a time), and once the call ended nothing more is sent.
   * `after.send` is the exception, for giving back what the call took from the page
   * (its remote objects), which has to happen also when the call ended meanwhile;
   * `after.input` lets go of a button or key the call still holds, once the page shows
   * no dialog (`after.late()`: it shows one), since Chromium drops input until then.
   */
  async page(targetId, scope) {
    let attaching = this.attached.get(targetId);
    if (!attaching) {
      attaching = this.pipe
        .send("Target.attachToTarget", { targetId, flatten: true })
        .then(({ sessionId }) => {
          if (typeof sessionId !== "string") throw refusal("BROWSER_CDP_FAILED");
          this.targets.set(sessionId, targetId);
          return sessionId;
        });
      this.attached.set(targetId, attaching);
      attaching.catch(() => {
        if (this.attached.get(targetId) === attaching) this.attached.delete(targetId);
      });
    }
    const sessionId = await attaching;
    const page = {
      targetId,
      sessionId,
      // How many commands really went to the page (a refused one does not).
      sent: 0,
      // `heavy`: a read that takes a busy page long; `timeoutMs`: its own wait.
      send: async (method, params = {}, { heavy: slow, timeoutMs } = {}) => {
        if (this.crashed.has(targetId) && !browserSide.has(method))
          throw refusal("BROWSER_TAB_CRASHED");
        if (over(scope)) throw scope.signal?.reason ?? refusal("BROWSER_CALL_TIMEOUT");
        // A page that shows a dialog answers nothing until the dialog is answered.
        const dialogs = besideDialog.has(method) ? null : this.dialogs;
        if (dialogs?.open(targetId)) throw dialogs.refusal(targetId);
        let wait =
          timeoutMs ?? (slow || heavy.has(method) ? this.limits.heavyMs : undefined);
        // Cut short to the call's deadline: without an answer it is the call's
        // timeout by construction, whatever the clock shows when its timer fires.
        const left = Number.isFinite(scope?.until) ? scope.until - Date.now() : Infinity;
        const cut = left <= (wait ?? this.pipe.timeoutMs);
        if (cut) wait = Math.max(1, left);
        page.sent++;
        const sent = this.pipe.send(method, params, sessionId, {
          ...(wait && { timeoutMs: wait }),
        });
        // A dialog that opens while the command waits ends the wait at once.
        let stop = () => {};
        const opened = new Promise((_, reject) => {
          if (dialogs)
            stop = dialogs.watch(targetId, () => reject(dialogs.refusal(targetId)));
        });
        try {
          return await Promise.race([sent, opened]);
        } catch (error) {
          if (error?.code !== "BROWSER_CDP_TIMEOUT") throw error;
          throw await this.unanswered(targetId, error, scope, cut);
        } finally {
          stop();
          sent.catch(() => {});
        }
      },
      after: {
        send: (method, params = {}) => this.pipe.send(method, params, sessionId),
        late: () => !!this.dialogs?.open(targetId),
        input: (method, params) => {
          const send = () => this.pipe.send(method, params, sessionId).catch(() => {});
          if (this.dialogs) this.dialogs.afterwards(targetId, send);
          else send();
        },
      },
    };
    return page;
  }
}

// Whether the call of `scope` ended: its caller gone, or its deadline passed.
const over = (scope) =>
  !!scope && (scope.signal?.aborted === true || Date.now() >= (scope.until ?? Infinity));

/**
 * `tabs` (a PageTabs) for one call: its pages and health checks carry the call's
 * `scope` (`{ signal, until }`).
 */
export function tabsWithin(tabs, scope) {
  return new Proxy(tabs, {
    get(target, name) {
      if (name === "page") return (targetId) => target.page(targetId, scope);
      if (name === "health")
        return (targetId, timeoutMs) => target.health(targetId, timeoutMs, scope);
      const value = Reflect.get(target, name);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Whether `error` says that a tab hangs or crashed (the browser itself runs). */
export const tabDown = (error) =>
  error?.code === "BROWSER_TAB_UNRESPONSIVE" || error?.code === "BROWSER_TAB_CRASHED";
/** Whether `error` says that a tab's page cannot be asked: down, or showing a dialog. */
export const pageSilent = (error) =>
  tabDown(error) || error?.code === "BROWSER_DIALOG_OPEN";

/** Whether `error` is Chromium saying that a DOM node it was named no longer exists. */
export const nodeGone = (error) =>
  error?.code === "BROWSER_CDP_FAILED" &&
  /no node|could not find node|node .*not found/i.test(
    String(error.cdp?.message ?? error.message ?? ""),
  );

/** `page.send` for a call on a DOM node: a node that is gone is BROWSER_ELEMENT_STALE. */
export async function onNode(page, method, params) {
  try {
    return await page.send(method, params);
  } catch (error) {
    throw nodeGone(error) ? refusal("BROWSER_ELEMENT_STALE") : error;
  }
}

// Calls `fn` (its source, AgentPier's own) on the object `objectId` with `args`.
async function callOn(page, objectId, fn, args, options) {
  try {
    const { result, exceptionDetails } = await page.send(
      "Runtime.callFunctionOn",
      {
        objectId,
        functionDeclaration: fn,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
      },
      options,
    );
    if (exceptionDetails) throw refusal("BROWSER_CDP_FAILED");
    return result?.value;
  } finally {
    // Also when the call ended meanwhile: the object is given back either way.
    (page.after ?? page).send("Runtime.releaseObject", { objectId }).catch(() => {});
  }
}

/**
 * Runs `fn` (its source) on node `backendNodeId` with `args`; resolves its value.
 * `options`: `{ heavy }` for a read that takes a busy page long.
 */
export async function onElement(page, backendNodeId, fn, args = [], options) {
  const { object } = await onNode(page, "DOM.resolveNode", { backendNodeId });
  if (!object?.objectId) throw refusal("BROWSER_ELEMENT_STALE");
  return callOn(page, object.objectId, fn, args, options);
}

/** Runs `fn` (its source) on the page's document with `args`; resolves its value. */
export async function onDocument(page, fn, args = [], options) {
  const { result } = await page.send(
    "Runtime.evaluate",
    { expression: "document" },
    options,
  );
  if (!result?.objectId) throw refusal("BROWSER_CDP_FAILED");
  return callOn(page, result.objectId, fn, args, options);
}

/**
 * The centre of node `backendNodeId` in viewport CSS pixels, scrolled into view first
 * unless `scroll` is false.
 */
export async function centreOf(page, backendNodeId, { scroll = true } = {}) {
  if (scroll)
    await onNode(page, "DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch((error) => {
      // A node without a layout box of its own cannot be scrolled to; getBoxModel says.
      if (error?.code === "BROWSER_ELEMENT_STALE") throw error;
    });
  const { model } = await onNode(page, "DOM.getBoxModel", { backendNodeId });
  const quad = Array.isArray(model?.content) ? model.content : [];
  if (quad.length !== 8 || !quad.every(Number.isFinite))
    throw refusal("BROWSER_INPUT_INVALID", {
      detail: "That element has no area on the page to click (it is hidden).",
    });
  const xs = [quad[0], quad[2], quad[4], quad[6]];
  const ys = [quad[1], quad[3], quad[5], quad[7]];
  return {
    x: Math.round(xs.reduce((a, b) => a + b) / 4),
    y: Math.round(ys.reduce((a, b) => a + b) / 4),
  };
}

/**
 * The layout viewport in CSS pixels, `{ cssWidth, cssHeight }`, the part of it that is
 * shown, `shown: { x, y, width, height }` (all of it, but for a page zoomed in by a
 * pinch: then the visual viewport, which is what a screenshot shows), and the raw
 * metrics.
 */
export async function viewportOf(page) {
  const metrics = await page.send("Page.getLayoutMetrics");
  const layout = metrics?.cssLayoutViewport ?? {};
  const visual = metrics?.cssVisualViewport ?? {};
  const zoomed = visual.clientWidth > 0 && visual.clientHeight > 0;
  const shown = {
    x: zoomed && Number.isFinite(visual.offsetX) ? visual.offsetX : 0,
    y: zoomed && Number.isFinite(visual.offsetY) ? visual.offsetY : 0,
    width: zoomed ? visual.clientWidth : layout.clientWidth,
    height: zoomed ? visual.clientHeight : layout.clientHeight,
  };
  return { cssWidth: layout.clientWidth, cssHeight: layout.clientHeight, shown, metrics };
}

/**
 * The point of `{ x, y }` (fractions of what the viewport shows, as a screenshot
 * pictures it) in the layout viewport's CSS pixels, which mouse events take; null
 * when the viewport has no size.
 */
export function pointIn({ x, y }, { cssWidth, cssHeight, shown }) {
  if (!(cssWidth > 0) || !(cssHeight > 0) || !(shown?.width > 0) || !(shown.height > 0))
    return null;
  const within = (value, size) => Math.min(size - 1, Math.max(0, Math.round(value)));
  return {
    x: within(shown.x + x * shown.width, cssWidth),
    y: within(shown.y + y * shown.height, cssHeight),
  };
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
export const pause = (ms, signal) =>
  new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

/**
 * Asks the page `expression` (a boolean) every `everyMs` until it is true or
 * `timeoutMs` passed; resolves whether it became true. An evaluation that fails (a
 * page in the middle of loading) counts as false.
 */
export async function poll(page, expression, { timeoutMs, signal, everyMs = 200 }) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) return false;
    const answer = await page
      .send("Runtime.evaluate", { expression, returnByValue: true })
      .catch((error) => {
        if (pageSilent(error) || error?.code === "BROWSER_CLOSED") throw error;
        return null;
      });
    if (answer?.result?.value === true) return true;
    if (Date.now() + everyMs > end) return false;
    await pause(everyMs, signal);
  }
}

/** Waits up to `timeoutMs` for the page's document to finish loading. */
export const settle = (page, { timeoutMs = 10000, signal } = {}) =>
  poll(page, 'document.readyState === "complete"', { timeoutMs, signal });

/**
 * Watches tab `tab` of the browser behind `pipe` for the file dialogs its navigation
 * guard intercepts (browser-navigation-guard.js `fileChooser`), in the tab's page and
 * its frames: `tabOf(sessionId)` names the tab of the guard session that reports one,
 * and a dialog of another tab is ignored. `opened(ms, signal)` resolves the first one
 * since the watch began, `{ sessionId, mode, backendNodeId, at }` (the guard's session
 * of that page or frame, the dialog's mode, its file input when it has one, when it
 * arrived), or null when none opened within `ms`; `stop()` ends the watch. A dialog
 * nobody answers is simply dropped: the page may open another.
 */
export function fileDialogs(pipe, { tab, tabOf, now = Date.now }) {
  let found = null;
  let wake = null;
  const onEvent = (method, params, sessionId) => {
    if (method !== "Page.fileChooserOpened" || found) return;
    if (!tab || tabOf(sessionId) !== tab) return;
    found = {
      sessionId,
      mode: params?.mode,
      backendNodeId: params?.backendNodeId,
      at: now(),
    };
    wake?.();
  };
  pipe.on("event", onEvent);
  return {
    opened: (ms, signal) =>
      found || ms <= 0 || signal?.aborted
        ? Promise.resolve(found)
        : new Promise((resolve) => {
            const timer = setTimeout(done, ms);
            function done() {
              clearTimeout(timer);
              signal?.removeEventListener("abort", done);
              wake = null;
              resolve(found);
            }
            wake = done;
            signal?.addEventListener("abort", done, { once: true });
          }),
    stop: () => pipe.off("event", onEvent),
  };
}

const quietClicks = new WeakMap();
/**
 * When a tool last clicked in tab `tab` of the browser behind `pipe` without a file
 * dialog opening (a page may still open one late, from a timer of that click), or 0;
 * `quietClick(pipe, tab, at)` records such a click.
 */
export const lastQuietClick = (pipe, tab) => quietClicks.get(pipe)?.get(tab) ?? 0;
export function quietClick(pipe, tab, at) {
  let clicks = quietClicks.get(pipe);
  if (!clicks) quietClicks.set(pipe, (clicks = new Map()));
  clicks.set(tab, at);
}

/**
 * Turns on drag interception (`Input.setInterceptDrags`) for the page session
 * `sessionId` of the browser behind `pipe`, so that an HTML5 drag the page starts
 * (dragstart) is handed to the caller instead of to the system: `data()` is the drag
 * data of the first one since, or null.
 *
 * `stop({ at, release, dropped })` cleans up over the pipe itself, also after the call
 * that began it ended: a page must never be left in a drag, since it, and the owner's
 * live view with it, would take no more mouse input. A drag handed over and not
 * `dropped` (also one handed over after the caller last asked `data()`) is cancelled
 * at `at`; with `release`, the left button the caller still holds is released at
 * `at`; and interception is turned off again.
 */
export async function interceptDrags(pipe, sessionId) {
  let data = null;
  const onEvent = (method, params, from) => {
    if (method === "Input.dragIntercepted" && from === sessionId && !data)
      data = params?.data ?? null;
  };
  pipe.on("event", onEvent);
  const send = (method, params) => pipe.send(method, params, sessionId).catch(() => {});
  const off = () => send("Input.setInterceptDrags", { enabled: false });
  try {
    await pipe.send("Input.setInterceptDrags", { enabled: true }, sessionId);
  } catch (error) {
    pipe.off("event", onEvent);
    await off();
    throw error;
  }
  return {
    data: () => data,
    stop: async ({ at = null, release = false, dropped = false } = {}) => {
      pipe.off("event", onEvent);
      if (at && data && !dropped)
        await send("Input.dispatchDragEvent", {
          type: "dragCancel",
          ...at,
          data,
          modifiers: 0,
        });
      if (at && release)
        await send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          ...at,
          modifiers: 0,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
      await off();
    },
  };
}

const dragTurns = new WeakMap();
/**
 * Waits until no other drag runs in the browser behind `pipe` (they would share the
 * page's interception and take each other's drags), then resolves the function that
 * ends this one's turn. A caller that is gone (`signal`) stops waiting:
 * BROWSER_CALL_CANCELLED.
 */
export async function dragTurn(pipe, signal) {
  const before = dragTurns.get(pipe) ?? Promise.resolve();
  let end;
  const mine = new Promise((resolve) => (end = resolve));
  const turn = before.then(() => mine);
  dragTurns.set(pipe, turn);
  turn.then(() => {
    if (dragTurns.get(pipe) === turn) dragTurns.delete(pipe);
  });
  let stopWaiting;
  const cancelled = new Promise((_, reject) => {
    stopWaiting = () => reject(refusal("BROWSER_CALL_CANCELLED"));
    if (signal?.aborted) stopWaiting();
    else signal?.addEventListener("abort", stopWaiting, { once: true });
  });
  try {
    await Promise.race([before, cancelled]);
  } catch (error) {
    end();
    throw error;
  } finally {
    signal?.removeEventListener("abort", stopWaiting);
  }
  return end;
}
