// Its /json/version polls meet a browser that resets connections while it launches
// or quits; on macOS that must reject the poll, never end the process.
import "../../lib/socket-type-of-service.js";

/**
 * Watches one agent browser through its CDP port: `onClose` reports when it ends
 * (a stop, a crash, or no browser within `timeoutMs`). For a visible browser
 * (`windows`) it also keeps it out of the owner's way: it parks the windows a fresh
 * launch opens in the bottom-right corner of the screen they are on, with 40 pixels
 * left visible (a Wayland session ignores the position). It never minimizes them (AGENTPIER-240): Chromium treats a
 * minimized window's pages as hidden and stops painting them, focus emulation only
 * hides that from the page itself, and on a busy machine snapshots and clicks then
 * outlasted OpenClaw's 20-second browser budget. A parked window stays a normal,
 * visible window; the anti-throttling flags (openclaw-config/web-tools.js) keep it
 * rendering at full rate while other windows cover it. Focus emulation, held by this
 * CDP session, also tells the pages they have focus. Windows opened later (a login
 * popup) are left as they are. The CDP port is loopback-only and unauthenticated;
 * only the AgentPier server, the Gateway's owner, connects here.
 */
// What stays of a parked window on its screen, at the bottom-right corner (about what
// macOS keeps visible of a window moved further out anyway).
export const parkedVisiblePx = 40;
/**
 * Where a window goes on the screen it is on (`screen.avail*` of its page), or far
 * beyond any screen when that is unknown: the window manager then clamps it.
 */
export function parkPosition(screen) {
  const ok = ["availLeft", "availTop", "availWidth", "availHeight"].every((key) =>
    Number.isFinite(screen?.[key]),
  );
  if (!ok) return { left: 100000, top: 100000 };
  return {
    left: Math.round(screen.availLeft + screen.availWidth - parkedVisiblePx),
    top: Math.round(screen.availTop + screen.availHeight - parkedVisiblePx),
  };
}
const screenExpression =
  "({ availLeft: screen.availLeft, availTop: screen.availTop, availWidth: screen.availWidth, availHeight: screen.availHeight })";
const launchWindowMs = 10000;
// A CDP call that takes longer never holds a limit check or an idle sweep.
const commandTimeoutMs = 2000;
// Placing a window fails while a cold launch is still busy (a CDP call over its
// timeout, a page without its window yet): it is tried again, a few times.
const placeAttempts = 6;
export class BrowserWindowKeeper {
  constructor(
    cdpPort,
    {
      now = Date.now,
      fetch = globalThis.fetch,
      timeoutMs = 30000,
      windows = true,
      onClose = () => {},
      // The window manager may still move a window it just placed.
      settleMs = 300,
      retryMs = 500,
      // A browser-level socket without a port (a session browser's pipe): resolves
      // with a WebSocket-like object (socketLike in browsers/cdp-pipe.js).
      connect = null,
    } = {},
  ) {
    Object.assign(this, {
      cdpPort,
      now,
      fetch,
      timeoutMs,
      windows,
      onClose,
      settleMs,
      retryMs,
      opener: connect,
    });
    this.closed = false;
    this.attached = new Set();
    this.known = new Set();
    // Window id -> its bounds once placed (parked, or where a later window opened):
    // only the owner changes them afterwards.
    this.placed = new Map();
    // Window ids a page is placing right now: another page of the window waits.
    this.placing = new Set();
    this.pending = new Map();
    this.id = 0;
  }
  /**
   * Connects once the browser answers; resolves when it is watched or gave up.
   * `fresh` treats the browser as a fresh launch even if it answers at once.
   */
  async start({ fresh = false } = {}) {
    if (this.opener) return this.startOver(fresh);
    const deadline = this.now() + this.timeoutMs;
    let version,
      polls = 0;
    while (!this.closed && !version && this.now() < deadline) {
      polls++;
      try {
        const response = await this.fetch(
          `http://127.0.0.1:${this.cdpPort}/json/version`,
        );
        version = response.ok ? await response.json() : null;
      } catch {
        /* Not launched yet. */
      }
      if (!version) await new Promise((r) => setTimeout(r, 250).unref?.());
    }
    if (this.closed || !version?.webSocketDebuggerUrl) {
      this.finish();
      return false;
    }
    // Only a browser that came up while we waited is a fresh launch whose windows
    // are parked; one already running keeps its windows where they are.
    this.launchedAt = polls > 1 || fresh ? this.now() : null;
    await this.connect(version.webSocketDebuggerUrl);
    return !this.closed;
  }
  // A browser reached through `connect`: no port to poll, it runs already.
  async startOver(fresh) {
    let ws;
    try {
      ws = await this.opener();
    } catch {
      /* The browser went away. */
    }
    if (this.closed || !ws) {
      if (ws) ws.close();
      this.finish();
      return false;
    }
    this.launchedAt = fresh ? this.now() : null;
    await this.connect(null, ws);
    return !this.closed;
  }
  finish() {
    const first = !this.ended;
    this.closed = this.ended = true;
    for (const { reject } of this.pending.values()) reject(Error("closed"));
    this.pending.clear();
    try {
      this.ws?.close();
    } catch {
      /* Already closed. */
    }
    if (first) this.onClose();
  }
  /**
   * Whether the owner has one of the browser's windows open: one that is not
   * minimized and that the owner changed since it was placed (moved, resized,
   * maximized or full screen). A window without a record counts as untouched.
   */
  async inUse() {
    for (const windowId of this.known) {
      try {
        const { bounds } = await this.send("Browser.getWindowBounds", { windowId });
        if (!bounds?.windowState || bounds.windowState === "minimized") continue;
        const placed = this.placed.get(windowId);
        if (placed && !sameBounds(bounds, placed)) return true;
      } catch {
        /* Closed meanwhile. */
      }
    }
    return false;
  }
  connect(url, socket) {
    return new Promise((resolve) => {
      const ws = (this.ws = socket ?? new WebSocket(url));
      ws.onopen = async () => {
        ws.onmessage = (event) => this.message(event.data);
        try {
          await this.send("Target.setDiscoverTargets", { discover: true });
          const { targetInfos = [] } = await this.send("Target.getTargets");
          await Promise.all(targetInfos.map((info) => this.page(info)));
        } catch {
          /* The browser went away meanwhile. */
        }
        resolve();
      };
      // Node reports a failed connection by an error alone, without close.
      ws.onerror = ws.onclose = () => {
        this.lost(ws);
        resolve();
      };
    });
  }
  lost(ws) {
    if (this.ws !== ws) return;
    for (const { reject } of this.pending.values()) reject(Error("closed"));
    this.pending.clear();
    // OpenClaw's first launch of a new profile starts a bootstrap browser that it
    // ends at once, then the real one (2026.10.7): an early end of a fresh launch
    // waits once for the next browser on the port. A pipe has no next browser.
    const early =
      this.launchedAt != null && this.now() - this.launchedAt <= launchWindowMs;
    if (!this.closed && !this.opener && early && !this.relaunched) {
      this.relaunched = true;
      this.ws = null;
      for (const set of [this.attached, this.known, this.placed, this.placing])
        set.clear();
      this.start({ fresh: true }).catch(() => {});
      return;
    }
    this.finish();
  }
  /** One CDP call; a browser that does not answer within `timeoutMs` fails it. */
  send(method, params = {}, sessionId, timeoutMs = commandTimeoutMs) {
    if (this.closed || this.ws?.readyState !== 1) return Promise.reject(Error("closed"));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error("timeout"));
      }, timeoutMs);
      timer.unref?.();
      const done = (fn) => (value) => {
        clearTimeout(timer);
        fn(value);
      };
      this.pending.set(id, { resolve: done(resolve), reject: done(reject) });
      this.ws.send(
        JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }),
      );
    });
  }
  message(data) {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(Error(msg.error.message || "CDP error"));
      else resolve(msg.result || {});
    } else if (
      msg.method === "Target.targetCreated" ||
      msg.method === "Target.targetInfoChanged"
    )
      this.page(msg.params?.targetInfo).catch(() => {});
  }
  /**
   * Keeps focus emulation on a page and places its window once: a fresh launch's
   * window is parked. A failed step is tried again on the same connection: on a busy
   * runner a single failure once left the window where it opened (AGENTPIER-288).
   * Whether the window is parked is decided when its page first shows up.
   */
  async page(info) {
    if (
      !this.windows ||
      !info ||
      info.type !== "page" ||
      this.attached.has(info.targetId)
    )
      return;
    this.attached.add(info.targetId);
    // Only a fresh launch's windows are parked; a later one (a login popup) stays
    // where it opened.
    const park =
      this.launchedAt != null && this.now() - this.launchedAt <= launchWindowMs;
    const ws = this.ws;
    const state = { targetId: info.targetId, park, ws };
    for (let attempt = 1; ; attempt++) {
      try {
        await this.place(state);
        return;
      } catch {
        // The page or the browser closed meanwhile, or the browser is still busy.
        if (this.closed || this.ws !== ws || attempt >= placeAttempts) return;
        await new Promise((r) => setTimeout(r, this.retryMs).unref?.());
      }
    }
  }
  /** One attempt of `page`; `state` keeps what an earlier attempt already did. */
  async place(state) {
    const send = (...args) =>
      this.ws === state.ws ? this.send(...args) : Promise.reject(Error("closed"));
    if (!state.sessionId) {
      const { sessionId } = await send("Target.attachToTarget", {
        targetId: state.targetId,
        flatten: true,
      });
      state.sessionId = sessionId;
    }
    if (!state.focused) {
      await send(
        "Emulation.setFocusEmulationEnabled",
        { enabled: true },
        state.sessionId,
      );
      state.focused = true;
    }
    const { windowId } = await send("Browser.getWindowForTarget", {
      targetId: state.targetId,
    });
    this.known.add(windowId);
    if (this.placed.has(windowId) || this.placing.has(windowId)) return;
    this.placing.add(windowId);
    try {
      if (state.park) {
        // A position applies to a normal window only (a restored profile may open
        // maximized).
        const set = (bounds) => send("Browser.setWindowBounds", { windowId, bounds });
        await set({ windowState: "normal" });
        const screen = await send(
          "Runtime.evaluate",
          { expression: screenExpression, returnByValue: true },
          state.sessionId,
        ).catch(() => null);
        await set(parkPosition(screen?.result?.value));
      }
      if (this.settleMs) await new Promise((r) => setTimeout(r, this.settleMs).unref?.());
      const { bounds } = await send("Browser.getWindowBounds", { windowId });
      if (this.ws === state.ws) this.placed.set(windowId, bounds);
    } finally {
      // After a relaunch the sets are fresh; a window id there is the new browser's.
      if (this.ws === state.ws) this.placing.delete(windowId);
    }
  }
  /** Stops watching; `onClose` is not called for a close AgentPier asked for. */
  close() {
    this.closed = this.ended = true;
    try {
      this.ws?.close();
    } catch {
      /* Already closed. */
    }
  }
}

function sameBounds(bounds, placed) {
  return (
    bounds.windowState === placed.windowState &&
    ["left", "top", "width", "height"].every((key) => bounds[key] === placed[key])
  );
}
