import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { navigationAllowed } from "../assistants/browser-navigation.js";
import {
  screencastFrame,
  screencastOptions,
} from "../assistants/browser-screencast-frame.js";
import { pagesOf } from "./browser-page.js";
import { socketLike } from "./cdp-pipe.js";

/*
 * The owner's live view of a session browser (browser-live-view.js, the agents' view
 * reused). This adapter gives that view what an agent's runtime gives it: the part of
 * OpenClaw's browser control API the view calls (`GET /`, `GET /tabs`,
 * `POST /screencast`, `POST /navigate`, `POST /tabs/focus`, `DELETE /tabs/:id`) and
 * the screencast stream of a ticket, both over the browser's one CDP pipe; no TCP port
 * is ever opened. The takeover's input takes the pipe through `viewProfile().connect`.
 *
 * Only tab-level calls go out (attach, Page.*, activate, close): the navigation guard
 * owns the browser-level switches. A full viewer and a takeover each `hold()` the
 * browser from its idle stop until they end. The owner's take marks the lease
 * (`lease.ownerTake`, which refuses and tells the sessions) and its end hands it back.
 */
const ticketMs = 30000;
const problem = (code) => Object.assign(Error(code), { code });

export function sessionBrowserAdapter({
  store,
  processes,
  lease,
  // The name of session `id` (for the holder in the view's state), or null.
  sessionName = () => null,
  lookup,
}) {
  const tickets = new Map();
  const connects = new Map();
  const viewerHolds = new Map();
  const takeoverHolds = new Map();
  let named = { sessionId: null, name: null };

  const pipeOf = (id) => {
    const pipe = processes.running(id) ? processes.get(id).pipe() : null;
    if (!pipe) throw problem("BROWSER_NOT_RUNNING");
    return pipe;
  };
  const hold = (holds, id, reason) => {
    const process = processes.get(id);
    const held = holds.get(id);
    if (held?.process === process) return;
    held?.release();
    holds.set(id, { process, release: process.hold(reason) });
  };
  const unhold = (holds, id) => {
    holds.get(id)?.release();
    holds.delete(id);
  };
  const tabNamed = async (pages, targetId) => {
    const tab = (await pages.tabs()).find((one) => one.targetId === targetId);
    if (!tab) throw problem("BROWSER_NO_TAB");
    return tab;
  };

  async function request(id, { method = "GET", path, body } = {}) {
    if (method === "GET" && path === "/") {
      const running = processes.running(id);
      if (!running) unhold(viewerHolds, id);
      return { running };
    }
    const pipe = pipeOf(id);
    const pages = pagesOf(pipe);
    if (method === "GET" && path === "/tabs")
      return { tabs: (await pages.tabs()).map((tab) => ({ ...tab, type: "page" })) };
    if (method === "POST" && path === "/screencast") {
      // Without a pick it shows the tab the session works in.
      const tab = body?.targetId
        ? await tabNamed(pages, String(body.targetId))
        : await pages.currentTab({ create: false });
      if (!tab) throw problem("BROWSER_NO_TAB");
      const now = Date.now();
      for (const [key, ticket] of tickets) if (ticket.expires < now) tickets.delete(key);
      const key = randomBytes(16).toString("hex");
      tickets.set(key, {
        id,
        tab,
        options: screencastOptions(body),
        expires: now + ticketMs,
      });
      return { wsPath: `/screencast/${key}`, targetId: tab.targetId, url: tab.url };
    }
    if (method === "POST" && path === "/navigate") return navigate(id, pages, body);
    if (method === "POST" && path === "/tabs/focus") {
      const tab = await tabNamed(pages, String(body?.targetId || ""));
      await pipe.send("Target.activateTarget", { targetId: tab.targetId });
      pages.select(tab.targetId);
      return { ok: true, targetId: tab.targetId };
    }
    const closing = method === "DELETE" && /^\/tabs\/([^/]+)$/.exec(String(path || ""));
    if (closing) {
      const tab = await tabNamed(pages, decodeURIComponent(closing[1]));
      await pipe.send("Target.closeTarget", { targetId: tab.targetId });
      return { ok: true, targetId: tab.targetId };
    }
    throw problem("BROWSER_ROUTE_UNKNOWN");
  }

  // The owner's address, under the browser's own private-network setting; the
  // navigation guard holds the page's every request to it as well.
  async function navigate(id, pages, body) {
    const url = String(body?.url || "");
    const allowed = await navigationAllowed(url, {
      allowPrivateNetwork: store.get(id)?.allowPrivateNetwork === true,
      ...(lookup && { lookup }),
    });
    if (!allowed) throw problem("BROWSER_NAVIGATION_BLOCKED");
    const tab = body?.targetId
      ? await tabNamed(pages, String(body.targetId))
      : await pages.currentTab();
    const page = await pages.page(tab.targetId);
    const result = await page.send("Page.navigate", { url });
    const errorText = typeof result?.errorText === "string" ? result.errorText : "";
    if (/ERR_BLOCKED_BY_CLIENT|ERR_BLOCKED_BY_ADMINISTRATOR/.test(errorText))
      throw problem("BROWSER_NAVIGATION_BLOCKED");
    if (errorText) throw problem("BROWSER_NAVIGATION_FAILED");
    return { ok: true, targetId: tab.targetId, url };
  }

  /** The screencast a ticket of browser `id` names; synchronous, as the agents'. */
  function openStream(id, { path } = {}) {
    const key = /^\/screencast\/([0-9a-f]{32})$/.exec(String(path || ""))?.[1];
    const ticket = key && tickets.get(key);
    if (!ticket || ticket.id !== id || ticket.expires < Date.now())
      throw problem("BROWSER_TICKET_INVALID");
    tickets.delete(key);
    return new PipeScreencast(pipeOf(id), ticket.tab, ticket.options);
  }

  // One per browser, so a takeover keeps its input channel across calls.
  const connectFor = (id) => {
    if (!connects.has(id)) connects.set(id, async () => socketLike(pipeOf(id)));
    return connects.get(id);
  };

  return {
    ready: () => true,
    port: (id) => ({
      request: (options) => request(id, options),
      openStream: (options) => openStream(id, options),
    }),
    viewProfile: (id) => (store.get(id) ? { name: id, connect: connectFor(id) } : null),
    viewReason: () => "missing",
    /** A full viewer holds the browser from its idle stop; a preview never. */
    watched(id, { full } = {}) {
      if (full) hold(viewerHolds, id, "viewer");
      else unhold(viewerHolds, id);
    },
    /** The view of browser `id` ended. */
    unwatched: (id) => unhold(viewerHolds, id),
    async ownerStart(id) {
      if (!store.get(id)) throw problem("BROWSER_NOT_FOUND");
      await processes.get(id).start();
    },
    async ownerStop(id) {
      if (processes.running(id)) await processes.get(id).stop("owner");
    },
    /** The session holding browser `id`'s lease: `{ sessionId, name }`, or null. */
    holder(id) {
      const sessionId = lease.holder(id);
      if (!sessionId) return null;
      if (named.sessionId !== sessionId)
        named = { sessionId, name: String(sessionName(sessionId) ?? "") };
      return { ...named };
    },
    /** The owner took browser `id` over: the sessions are refused and told. */
    taken(id) {
      lease.ownerTake(id);
      if (store.get(id)) hold(takeoverHolds, id, "takeover");
    },
    /**
     * The takeover ended: the sessions may go on and are told; at a shutdown
     * ("stopped") nobody is told, as the agents' view tells no agent.
     */
    returned(id, reason) {
      unhold(takeoverHolds, id);
      if (reason !== "stopped") lease.ownerHandBack(id);
    },
  };
}

/**
 * CDP's screencast of one tab over the pipe, as the live view reads an agent's: a text
 * `{ type: "ready", targetId, url, title }` once, `{ type: "meta", url }` on a main
 * frame navigation, one binary frame per picture (browser-screencast-frame.js); "close"
 * with 4004 when the tab went away, 1000 otherwise. Its own attached session, so its
 * end never detaches the sessions the tools use.
 */
class PipeScreencast extends EventEmitter {
  constructor(pipe, tab, options) {
    super();
    Object.assign(this, { pipe, tab, options });
    this.ended = false;
    this.sessionId = null;
    this.onEvent = (method, params, sessionId) => this.event(method, params, sessionId);
    this.onClose = () => this.end(1000);
    pipe.on("event", this.onEvent);
    pipe.once("close", this.onClose);
    this.start().catch(() => this.close());
  }
  async start() {
    const { targetId, url, title } = this.tab;
    const { sessionId } = await this.pipe.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    this.sessionId = sessionId;
    if (this.ended) return this.detach();
    await this.pipe.send("Page.enable", {}, sessionId);
    await this.pipe.send("Page.startScreencast", this.options, sessionId);
    if (this.ended) return;
    this.text({ type: "ready", targetId, url, title });
  }
  text(message) {
    this.emit("message", Buffer.from(JSON.stringify(message)), false);
  }
  event(method, params, sessionId) {
    if (this.ended || !this.sessionId) return;
    if (!sessionId) {
      if (
        (method === "Target.detachedFromTarget" &&
          params?.sessionId === this.sessionId) ||
        (method === "Target.targetDestroyed" && params?.targetId === this.tab.targetId)
      )
        this.end(4004);
      return;
    }
    if (sessionId !== this.sessionId) return;
    if (method === "Page.frameNavigated" && !params?.frame?.parentId)
      this.text({ type: "meta", url: String(params?.frame?.url || "") });
    if (method !== "Page.screencastFrame") return;
    this.pipe
      .send("Page.screencastFrameAck", { sessionId: params?.sessionId }, sessionId)
      .catch(() => {});
    const frame = screencastFrame(params);
    if (frame) this.emit("message", frame, true);
  }
  detach() {
    const sessionId = this.sessionId;
    if (!sessionId || this.pipe.closed) return;
    this.pipe.send("Page.stopScreencast", {}, sessionId).catch(() => {});
    this.pipe.send("Target.detachFromTarget", { sessionId }).catch(() => {});
  }
  end(code) {
    if (this.ended) return;
    this.ended = true;
    this.pipe.off("event", this.onEvent);
    this.pipe.off("close", this.onClose);
    this.emit("close", code);
  }
  close() {
    if (!this.ended) this.detach();
    this.end(1000);
  }
}
