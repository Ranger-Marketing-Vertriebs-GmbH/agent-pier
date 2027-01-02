/*
 * The requests each tab of a session browser has running, counted from the Network
 * events of its page and frames. The navigation guard enables Network on every page
 * and frame session it holds (browser-navigation-guard.js) and `tabOf(sessionId)`
 * names the tab such a session belongs to; this only listens on the pipe and counts.
 * No address, header or body of a request is kept: its id, its frame and document,
 * when it started, its kind and whether it carries a body.
 *
 * `pending(tab)` says what runs now, for `wait`: `running` (the requests that count),
 * `ignored` (those that do not: see below) and `quietMs`, how long no request that
 * counts has started or ended. Two kinds of request never end by themselves and must
 * not keep a page from counting as settled:
 * - a stream (an EventSource, or an answer of type `text/event-stream`);
 * - a request that has been running for longer than `longMs` (long polling, a slow
 *   download, a large upload).
 * WebSockets are no requests here at all, and a worker's requests are not seen.
 *
 * A request that is still running when its document is replaced ends without an
 * event of its own. When a frame shows a new document (`Page.frameNavigated`) or is
 * removed (`Page.frameDetached`), the requests of that frame and of the frames inside
 * it are over, except those of the new document itself; a tab's main frame takes all
 * of the tab's requests with it. An upload cut off like that counts as failed.
 *
 * `markUpload(tab)` starts counting uploads for `upload`: the requests with a body
 * (a form post, an XHR or fetch with a body; no beacon) that start from then on, as
 * `uploads(tab)`: `{ running, finished, failed }`. Failed is a request that broke off
 * or was answered with a status of 400 or more. The counts start over at the next
 * `markUpload`; `uploads` is null for a tab without one.
 */
export const REQUEST_LIMITS = Object.freeze({ longMs: 10000, perTab: 2000 });

const streams = new Set(["EventSource", "WebSocket"]);
// Requests with a body that are no upload: beacons and reports.
const notes = new Set(["Ping", "CSPViolationReport"]);

export class TabRequests {
  /** `pipe`: the browser's CdpPipe; `tabOf(sessionId)`: the tab of a guard session. */
  constructor(pipe, tabOf, { now = Date.now, limits = REQUEST_LIMITS } = {}) {
    Object.assign(this, { pipe, tabOf, now, limits });
    // tab -> { requests: Map(requestId -> entry), last, since, finished, failed }
    this.tabs = new Map();
    this.started = now();
    this.onEvent = (method, params, sessionId) => this.event(method, params, sessionId);
    pipe.on("event", this.onEvent);
    pipe.once("close", () => this.close());
  }

  close() {
    this.pipe.off("event", this.onEvent);
    this.tabs.clear();
  }

  #tab(tab) {
    let state = this.tabs.get(tab);
    if (!state) {
      state = {
        requests: new Map(),
        // frame -> the frame it lies in, for the frames the tab was seen to hold.
        parents: new Map(),
        last: null,
        since: null,
        finished: 0,
        failed: 0,
      };
      this.tabs.set(tab, state);
    }
    return state;
  }

  // The end of request `id` of `state`: `ok` when it was answered to its end.
  #end(state, id, ok) {
    const entry = state.requests.get(id);
    if (!entry) return;
    state.requests.delete(id);
    if (!entry.stream) state.last = this.now();
    if (!entry.upload) return;
    if (ok && !(entry.status >= 400)) state.finished++;
    else state.failed++;
  }

  // Whether frame `frame` of `state` is `ancestor` or lies inside it.
  #inside(state, frame, ancestor) {
    for (let at = frame, depth = 0; at && depth < 64; depth++) {
      if (at === ancestor) return true;
      at = state.parents.get(at);
    }
    return false;
  }

  // Frames of a tab, as its page and frame sessions report them.
  #frame(method, params, sessionId) {
    const tab = this.tabOf(sessionId);
    if (!tab) return;
    const state = this.#tab(tab);
    if (method === "Page.frameAttached") {
      if (typeof params?.frameId !== "string" || state.parents.size >= this.limits.perTab)
        return;
      state.parents.set(params.frameId, params.parentFrameId);
      return;
    }
    const navigated = method === "Page.frameNavigated";
    const frame = navigated ? params?.frame?.id : params?.frameId;
    if (typeof frame !== "string") return;
    // The document a frame shows now keeps its own requests.
    const loader = navigated ? params.frame.loaderId : null;
    const main = navigated && !params.frame.parentId;
    for (const [id, entry] of [...state.requests]) {
      if (loader && entry.loader === loader) continue;
      if (main || this.#inside(state, entry.frame, frame)) this.#end(state, id, false);
    }
    if (main) state.parents.clear();
    else if (!navigated) state.parents.delete(frame);
    else
      for (const child of [...state.parents.keys()])
        if (child !== frame && this.#inside(state, child, frame))
          state.parents.delete(child);
  }

  event(method, params, sessionId) {
    if (method === "Target.targetDestroyed")
      return void this.tabs.delete(params?.targetId);
    if (method === "Target.targetCrashed") {
      const state = this.tabs.get(params?.targetId);
      for (const id of [...(state?.requests.keys() ?? [])]) this.#end(state, id, false);
      return;
    }
    // A frame or page that is gone ends its requests without a word.
    if (method === "Target.detachedFromTarget") {
      for (const state of this.tabs.values())
        for (const [id, entry] of [...state.requests])
          if (entry.session === params?.sessionId) this.#end(state, id, false);
      return;
    }
    if (!sessionId) return;
    if (
      method === "Page.frameNavigated" ||
      method === "Page.frameDetached" ||
      method === "Page.frameAttached"
    )
      return void this.#frame(method, params, sessionId);
    if (!method.startsWith("Network.")) return;
    const id = params?.requestId;
    if (typeof id !== "string") return;
    if (method === "Network.requestWillBeSent") {
      const tab = this.tabOf(sessionId);
      if (!tab) return;
      const state = this.#tab(tab);
      const known = state.requests.get(id);
      // A redirect sends the same request on.
      if (known) return void (known.session = sessionId);
      const stream = streams.has(params.type);
      const body = params.request?.hasPostData === true;
      state.requests.set(id, {
        session: sessionId,
        frame: params.frameId,
        loader: params.loaderId,
        at: this.now(),
        stream,
        upload: body && !notes.has(params.type) && state.since !== null,
        status: 0,
      });
      if (!stream) state.last = this.now();
      while (state.requests.size > this.limits.perTab)
        state.requests.delete(state.requests.keys().next().value);
      return;
    }
    // The other events name a request some session of the same tab began.
    for (const state of this.tabs.values()) {
      const entry = state.requests.get(id);
      if (!entry) continue;
      if (method === "Network.responseReceived") {
        if (Number.isInteger(params.response?.status))
          entry.status = params.response.status;
        if (/^text\/event-stream\b/i.test(String(params.response?.mimeType ?? "")))
          entry.stream = true;
      } else if (method === "Network.loadingFinished") this.#end(state, id, true);
      else if (method === "Network.loadingFailed") this.#end(state, id, false);
      return;
    }
  }

  /** What tab `tab` has running now: `{ running, ignored, quietMs }`. */
  pending(tab, { longMs = this.limits.longMs } = {}) {
    const state = this.tabs.get(tab);
    const now = this.now();
    let running = 0,
      ignored = 0,
      aged = 0;
    for (const entry of state?.requests.values() ?? []) {
      if (entry.stream) ignored++;
      else if (now - entry.at >= longMs) {
        ignored++;
        aged = Math.max(aged, entry.at + longMs);
      } else running++;
    }
    // Quiet since the last start or end, or since a long request stopped counting.
    const since = Math.max(state?.last ?? this.started, aged);
    return { running, ignored, quietMs: running ? 0 : Math.max(0, now - since) };
  }

  /**
   * Uploads of tab `tab` count from now on, from zero. Returns a function that takes
   * this back, for files that could not be handed to the page after all.
   */
  markUpload(tab) {
    const state = this.#tab(tab);
    const { since, finished, failed } = state;
    const uploads = [...state.requests.values()].filter((entry) => entry.upload);
    Object.assign(state, { since: this.now(), finished: 0, failed: 0 });
    for (const entry of uploads) entry.upload = false;
    return () => {
      Object.assign(state, { since, finished, failed });
      for (const entry of uploads) entry.upload = true;
    };
  }

  /** `{ running, finished, failed }` since the tab's last `markUpload`, or null. */
  uploads(tab) {
    const state = this.tabs.get(tab);
    if (!state || state.since === null) return null;
    let running = 0;
    for (const entry of state.requests.values()) if (entry.upload) running++;
    return { running, finished: state.finished, failed: state.failed };
  }
}
