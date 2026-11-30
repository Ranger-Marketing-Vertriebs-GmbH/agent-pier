import { BRIDGE_BUNDLE } from "./bridge-files.js";
import { capabilitiesUpdate, code, helloSummary, sha } from "./bridge-hello.js";
import { FOUND_KINDS, FoundListeners, accepts, foundLists } from "./bridge-found.js";
import { iphoneView } from "./bridge-iphones.js";
import { foundView, routeOf } from "./bridge-phones.js";
import { simulatorView } from "./bridge-simulators.js";
import { PASSING, pinnedNode, updateState } from "./bridge-update-state.js";
import { Mux } from "./protocol/mux.js";
import {
  CLOSE,
  OLDEST_MAJOR,
  PROTOCOL_MAJOR,
  acceptsProtocol,
} from "./protocol/constants.js";

/*
 * The live links of paired device bridges, one per bridge (bridge-websocket.js
 * hands each accepted socket over with its bridge record).
 *
 * - A link carries a Mux (protocol/mux.js). The client must send `hello` within
 *   `helloMs` (10 s), otherwise the socket closes with 4400; the server answers
 *   `{ t: "welcome", bridgeId, protocol }`. Only a link with a hello counts as
 *   online and is offered through `connection`.
 * - A second link of the same bridge replaces the first, which closes with 4001.
 * - Heartbeat: every `pingMs` (30 s) the server pings; a link that sent no pong
 *   since the last ping is terminated (the client sees 1006; the reason is 4408).
 *   The client sends its own `ping` request, which is answered with `{}`.
 * - When a link ends, every channel and request on it fails with DEVICE_UNAVAILABLE
 *   and the reason DEVICE_BRIDGE_OFFLINE (DEVICE_BRIDGE_UNPAIRED after an unpair).
 * - A client of an older protocol major stays connected and is listed as outdated
 *   (`protocol.outdated`); within a major, capabilities decide.
 *
 * Self-update: which bridge is due for which update, and the view's `update`, are
 * decided in bridge-update-state.js; the hub asks a due bridge once it is idle
 * (`idle(bridgeId)`, bridge-idle.js `bridgeIdleAt`): at the hello, or later at the
 * first change that makes it idle (`offerUpdates()`, called on every change of the
 * devices), or when its last use is `busyMs` old (one timer for the earliest such
 * time; a bridge busy for another reason is looked at again after `recheckMs`,
 * besides every change). It never asks one link twice for the same thing.
 *
 * Phones: an online bridge reports the phones it finds (`{ t: "phones", list }`,
 * bridge-phones.js). The hub keeps the latest list of each link and forgets it when
 * the link ends; `found(bridgeId)` answers it, `route(bridgeId, identity)` the adb
 * serial that phone is reached by (USB first), and the view's `found` lists them
 * with the device each was added as (`deviceIdOf(bridgeId, identity)`).
 *
 * Simulators: a bridge on a Mac reports the iOS Simulators it finds the same way
 * (`{ t: "simulators", list }`, bridge-simulators.js): `simulators(bridgeId)`
 * answers the latest list (`listed(bridgeId)`: one came on this link),
 * `onSimulators` listeners hear each new one (`[]` when the link ended), and the
 * view's `simulators` lists them with the device each is (`simulatorIdOf(bridgeId,
 * udid)`).
 *
 * iPhones: a Mac reports the iPhones plugged into it as well (`{ t: "iphones",
 * list }`, bridge-iphones.js): `iphones(bridgeId)`, `listed(bridgeId, "iphones")`,
 * `onIphones`, and the view's `iphones` with the device each was added as
 * (`iphoneIdOf(bridgeId, udid)`). Each kind is kept per link (bridge-found.js).
 *
 * `changed()` hears every change of the view; `onConnection` listeners hear a link
 * that said hello (`connection`) and its end (`null`); `onPhones` listeners hear
 * every new list of a bridge (`(bridgeId, list)`, `[]` when its link ended).
 */
export const BUNDLE_PATH = `/bridge/${BRIDGE_BUNDLE}`;
const OFFLINE_REASONS = {
  [CLOSE.unpaired]: "DEVICE_BRIDGE_UNPAIRED",
};
const refused = (code) => Object.assign(new Error(code), { code, status: 409 });
const offline = (reason = "DEVICE_BRIDGE_OFFLINE") =>
  Object.assign(new Error(`DEVICE_UNAVAILABLE: ${reason}`), {
    code: "DEVICE_UNAVAILABLE",
    status: 409,
    reason,
  });

export class BridgeHub {
  #links = new Map();
  #known = new Map();
  #listeners = new Set();
  #found;
  // Bridge id -> `{ hash, problem }`: the update it was asked for since its last
  // hello, and the code it refused it with.
  #offers = new Map();
  #recheck = null;
  constructor({
    store,
    now = Date.now,
    timers = globalThis,
    changed = () => {},
    pingMs = 30_000,
    helloMs = 10_000,
    closeGraceMs = 1000,
    target = () => null,
    node = () => null,
    idle = () => -Infinity,
    recheckMs = 60_000,
    updateTimeoutMs = 300_000,
    // An offer with Node waits beyond the bridge's 10-minute archive download.
    nodeUpdateTimeoutMs = 15 * 60_000,
    deviceIdOf = () => null,
    simulatorIdOf = () => null,
    iphoneIdOf = () => null,
    log = (line) => console.error(line),
  }) {
    Object.assign(this, {
      store,
      now,
      timers,
      changed,
      pingMs,
      helloMs,
      closeGraceMs,
      target,
      node,
      idle,
      recheckMs,
      updateTimeoutMs,
      nodeUpdateTimeoutMs,
      deviceIdOf,
      simulatorIdOf,
      iphoneIdOf,
      log,
    });
    this.#found = new FoundListeners({ log: (line) => this.log(line) });
  }

  /** Takes over the open socket `ws` of `bridge` (a store record) reached at `origin`. */
  accept(ws, bridge, origin) {
    const link = {
      id: bridge.id,
      ws,
      origin,
      hello: null,
      alive: true,
      ended: false,
      ping: null,
      helloTimer: null,
      offered: new Set(),
      // What the bridge found, per kind (bridge-found.js).
      found: foundLists(),
    };
    link.mux = new Mux({
      side: "server",
      send: (frame) => ws.send(frame),
      bufferedAmount: () => ws.bufferedAmount,
      // What application code threw on this link; the code only, never a token.
      onError: (error) =>
        this.log(
          `Device bridge ${bridge.id}: ${code(error?.code) || error?.name || "error"}`,
        ),
    });
    link.mux.onMessage("hello", (message) => this.#hello(link, message));
    // The client's heartbeat (protocol/frames.js) is answered at once.
    link.mux.onMessage("ping", () => ({}));
    for (const kind of Object.keys(FOUND_KINDS))
      link.mux.onMessage(kind, (message) => this.#list(link, kind, message.list));
    link.mux.onMessage("capabilities", (message) =>
      this.#capabilities(link, message.capabilities),
    );
    const previous = this.#links.get(bridge.id);
    this.#links.set(bridge.id, link);
    if (previous) this.#end(previous, CLOSE.replaced);
    ws.on("message", (data, binary) => {
      try {
        link.mux.receive(binary ? data : data.toString());
      } catch (error) {
        // A protocol error is the peer's; anything else is ours and is logged.
        if (error?.code !== "PROTOCOL")
          this.log(
            `Device bridge ${bridge.id}: a frame failed (${error?.name || "error"})`,
          );
        this.#end(link, CLOSE.protocol);
      }
    });
    ws.on("pong", () => {
      link.alive = true;
      this.#seen(link);
    });
    // A socket error is followed by its close.
    ws.on("error", () => {});
    ws.on("close", () => this.#gone(link));
    link.helloTimer = this.timers.setTimeout(() => {
      if (!link.hello) this.#end(link, CLOSE.protocol);
    }, this.helloMs);
    this.#arm(link);
  }

  /** The link of `bridgeId` once it said hello: `{ mux, hello, origin, supported }`. */
  connection(bridgeId) {
    const link = this.#links.get(bridgeId);
    if (!link?.hello || link.ended) return null;
    return {
      mux: link.mux,
      hello: link.hello,
      origin: link.origin,
      supported: acceptsProtocol(link.hello.protocol),
    };
  }

  online(bridgeId) {
    return this.connection(bridgeId) !== null;
  }

  /** `listener(bridgeId, connection | null)`; returns its removal. */
  onConnection(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  // The latest list of `kind` of the online bridge `bridgeId`.
  #listOf(bridgeId, kind) {
    return this.connection(bridgeId) ? this.#links.get(bridgeId).found.get(kind) : [];
  }

  /** `listener(bridgeId, phones)`; returns its removal. */
  onPhones(listener) {
    return this.#found.on("phones", listener);
  }

  /** The phones the online bridge `bridgeId` found, as bridge-phones.js keeps them. */
  found(bridgeId) {
    return this.#listOf(bridgeId, "phones");
  }

  /** `listener(bridgeId, simulators)`; returns its removal. */
  onSimulators(listener) {
    return this.#found.on("simulators", listener);
  }

  /** The simulators the online bridge `bridgeId` found (bridge-simulators.js). */
  simulators(bridgeId) {
    return this.#listOf(bridgeId, "simulators");
  }

  /** `listener(bridgeId, iphones)`; returns its removal. */
  onIphones(listener) {
    return this.#found.on("iphones", listener);
  }

  /** The iPhones the online bridge `bridgeId` found (bridge-iphones.js). */
  iphones(bridgeId) {
    return this.#listOf(bridgeId, "iphones");
  }

  /** Whether the online bridge `bridgeId` sent a list of `kind` on this link yet. */
  listed(bridgeId, kind = "simulators") {
    return !!this.connection(bridgeId) && this.#links.get(bridgeId).found.listed(kind);
  }

  /** The adb serial phone `identity` of bridge `bridgeId` is reached by, or null. */
  route(bridgeId, identity) {
    return routeOf(this.found(bridgeId).find((phone) => phone.identity === identity));
  }

  /** Closes the link of `bridgeId` with `closeCode` (4003 after an unpair). */
  disconnect(bridgeId, closeCode = CLOSE.normal) {
    const link = this.#links.get(bridgeId);
    if (link) this.#end(link, closeCode);
  }

  /** Every paired bridge with what its link (or its last hello) says. */
  view() {
    return this.store.list().map((bridge) => {
      const live = this.connection(bridge.id);
      const known = this.#known.get(bridge.id);
      const hello = live?.hello ?? known?.hello ?? null;
      return {
        id: bridge.id,
        name: bridge.name,
        online: !!live,
        createdAt: bridge.createdAt,
        lastSeenAt: bridge.lastSeenAt,
        os: hello?.os ?? null,
        arch: hello?.arch ?? null,
        node: hello?.node ?? null,
        protocol: hello
          ? {
              major: hello.protocol,
              supported: acceptsProtocol(hello.protocol),
              outdated: hello.protocol < OLDEST_MAJOR,
            }
          : null,
        capabilities: hello?.capabilities ?? null,
        autoUpdate: hello?.autoUpdate ?? null,
        update: hello ? this.#update(bridge.id, hello, known.origin).view : null,
        found: this.found(bridge.id).map((phone) =>
          foundView(phone, this.#deviceId(bridge.id, phone.identity)),
        ),
        simulators: this.simulators(bridge.id).map((simulator) =>
          simulatorView(
            simulator,
            this.#idOf(this.simulatorIdOf, bridge.id, simulator.udid),
          ),
        ),
        iphones: this.iphones(bridge.id).map((iphone) =>
          iphoneView(iphone, this.#idOf(this.iphoneIdOf, bridge.id, iphone.udid)),
        ),
      };
    });
  }

  /** Forgets what the last hello of an unpaired bridge said. */
  forget(bridgeId) {
    this.#known.delete(bridgeId);
    this.#offers.delete(bridgeId);
  }

  /** Every link closes with 1001 (the server stops). */
  close() {
    this.timers.clearTimeout(this.#recheck);
    this.#recheck = null;
    for (const link of [...this.#links.values()]) this.#end(link, CLOSE.stopping);
  }

  /** Asks every bridge that may update now to do so (the devices changed). */
  offerUpdates() {
    for (const link of this.#links.values()) this.#offer(link);
  }

  #deviceId(bridgeId, identity) {
    return this.#idOf(this.deviceIdOf, bridgeId, identity);
  }

  // The device a found entry was added as, by `lookup(bridgeId, identity)`.
  #idOf(lookup, bridgeId, identity) {
    try {
      return lookup(bridgeId, identity) ?? null;
    } catch {
      return null;
    }
  }

  // `{ t: "capabilities" }`: what the bridge can do changed after its hello (its
  // adb came up after a download); kept as the hello's, and listeners hear it.
  // Each side of the bridge names only its own key (bridge-hello.js).
  #capabilities(link, capabilities) {
    if (!link.hello || link.ended) return;
    link.hello = {
      ...link.hello,
      capabilities: capabilitiesUpdate(link.hello.capabilities, capabilities, {
        os: link.hello.os,
      }),
    };
    this.#known.set(link.id, { hello: link.hello, origin: link.origin });
    this.#tell(link.id, this.connection(link.id));
    this.changed();
  }

  // A new list of what the bridge of `link` found of `kind`: only a Mac that
  // reports iOS Simulators (iPhones) has any.
  #list(link, kind, list) {
    if (!link.hello || link.ended || !accepts(kind, link.hello)) return;
    this.#found.tell(kind, link.id, link.found.set(kind, list));
    this.changed();
  }

  #targetOf(origin) {
    try {
      return sha(this.target(origin));
    } catch (error) {
      this.log(`Device bridge update: no target (${error?.code || "error"})`);
      return null;
    }
  }

  #update(bridgeId, hello, origin) {
    return updateState({
      hello,
      target: this.#targetOf(origin),
      pinned: this.#nodeOf(hello),
      offer: this.#offers.get(bridgeId),
    });
  }

  #nodeOf(hello) {
    try {
      return pinnedNode(this.node(), hello);
    } catch (error) {
      this.log(`Device bridge update: no Node pin (${error?.code || "error"})`);
      return null;
    }
  }

  // Asks the bridge of `link` to update when everything above allows it now, or
  // looks again when it may.
  #offer(link) {
    if (!link.hello || link.ended) return;
    const due = this.#update(link.id, link.hello, link.origin);
    if (due.view.state !== "outdated" || link.offered.has(due.key)) return;
    const at = this.idle(link.id);
    const now = this.now();
    if (at === null || at > now) {
      this.#later(at ?? now + this.recheckMs);
      return;
    }
    this.#send(link, due);
  }

  /**
   * The owner asks bridge `bridgeId` to update now, whether it is idle or not and
   * with its auto-update off too; `force` tries a hash again that failed there.
   * Returns the bridge's view. Throws DEVICE_BRIDGE_NOT_FOUND (404),
   * DEVICE_BRIDGE_OFFLINE, DEVICE_BRIDGE_NOT_BUILT, DEVICE_BRIDGE_UPDATE_UNSUPPORTED
   * (a development build), DEVICE_BRIDGE_UP_TO_DATE or DEVICE_BRIDGE_UPDATE_FAILED
   * (the hash failed there; 409 each).
   */
  requestUpdate(bridgeId, { force = false } = {}) {
    this.store.get(bridgeId);
    const link = this.#links.get(bridgeId);
    if (!link?.hello || link.ended) throw refused("DEVICE_BRIDGE_OFFLINE");
    if (!this.#targetOf(link.origin)) throw refused("DEVICE_BRIDGE_NOT_BUILT");
    if (!link.hello.hash) throw refused("DEVICE_BRIDGE_UPDATE_UNSUPPORTED");
    const due = this.#update(link.id, link.hello, link.origin);
    if (due.view.state === "current") throw refused("DEVICE_BRIDGE_UP_TO_DATE");
    const view = () => this.view().find((bridge) => bridge.id === bridgeId);
    // Already under way on this link: asking again would only make it refuse as busy.
    const pending = this.#offers.get(bridgeId);
    if (pending?.link === link && pending.key === due.key && !pending.problem)
      return view();
    if (due.view.state === "failed" && !force)
      throw refused("DEVICE_BRIDGE_UPDATE_FAILED");
    this.#send(link, force ? { ...due, node: due.forcedNode } : due, {
      manual: true,
      ...(force && { force: true }),
    });
    return view();
  }

  // Sends the update request `due` (#update) on `link` and notes its answer.
  #send(link, due, extra = {}) {
    const { key, node } = due;
    const { target } = due.view;
    link.offered.add(key);
    // `accepted`: the bridge answered that the new version is in place.
    const offer = { hash: target, key, problem: null, accepted: false, link };
    this.#offers.set(link.id, offer);
    this.log(
      `Device bridge ${link.id}: asked to update to ${target.slice(0, 12)}` +
        (node ? ` with Node ${node.version}` : "") +
        (extra.manual ? " (by the owner)" : ""),
    );
    link.mux
      .request(
        { t: "update", hash: target, url: BUNDLE_PATH, ...(node && { node }), ...extra },
        {
          timeoutMs: node
            ? Math.max(this.updateTimeoutMs, this.nodeUpdateTimeoutMs)
            : this.updateTimeoutMs,
        },
      )
      .then(
        () => {
          offer.accepted = true;
        },
        (error) => {
          // A link that ended meanwhile may have swapped and restarted: its next
          // hello tells.
          if (link.ended || this.#offers.get(link.id) !== offer) return;
          offer.problem = code(error?.code) ?? "DEVICE_BRIDGE_UPDATE_REFUSED";
          this.log(`Device bridge ${link.id}: refused the update (${offer.problem})`);
          if (PASSING.has(offer.problem) && !extra.manual) {
            link.offered.delete(key);
            this.#later(this.now() + this.recheckMs);
          }
          this.changed();
        },
      );
    this.changed();
  }

  // One timer for the earliest time a bridge may become idle.
  #later(at) {
    if (this.#recheck && this.#recheck.at <= at) return;
    this.timers.clearTimeout(this.#recheck?.timer);
    const timer = this.timers.setTimeout(
      () => {
        this.#recheck = null;
        this.offerUpdates();
      },
      Math.max(0, at - this.now()),
    );
    timer?.unref?.();
    this.#recheck = { at, timer };
  }

  #hello(link, message) {
    if (link.hello) {
      this.#end(link, CLOSE.protocol);
      return undefined;
    }
    this.timers.clearTimeout(link.helloTimer);
    link.hello = helloSummary(message);
    this.#known.set(link.id, { hello: link.hello, origin: link.origin });
    // A new hello ends what an earlier one was asked: it tells how that went.
    this.#offers.delete(link.id);
    this.#seen(link);
    const welcome = { bridgeId: link.id, protocol: PROTOCOL_MAJOR };
    this.#tell(link.id, this.connection(link.id));
    this.changed();
    // After the welcome, which a hello sent as a request gets as its answer.
    setImmediate(() => this.#offer(link));
    // A hello sent as a request is answered; otherwise the welcome is its own message.
    if (message.id !== undefined) return welcome;
    link.mux.send({ t: "welcome", ...welcome });
    return undefined;
  }

  #seen(link, options) {
    try {
      this.store.seen(link.id, this.now(), options);
    } catch (error) {
      this.log(
        `Device bridge ${link.id}: could not note the last contact (${error?.code || "error"})`,
      );
    }
  }

  #arm(link) {
    link.ping = this.timers.setTimeout(() => {
      if (link.ended) return;
      if (!link.alive) {
        link.reason = CLOSE.heartbeat;
        link.ws.terminate();
        this.#gone(link);
        return;
      }
      link.alive = false;
      try {
        link.ws.ping();
      } catch {
        // The close that follows ends the link.
      }
      this.#arm(link);
    }, this.pingMs);
    link.ping?.unref?.();
  }

  // Closes the socket with `closeCode` and ends the link at once. A peer that does
  // not answer the close frame within `closeGraceMs` (a laptop asleep, a dropped
  // network) is terminated, so neither the link nor a shutdown waits for it. The
  // timer is a real one: it bounds the process's own exit.
  #end(link, closeCode) {
    if (link.ended) return;
    link.reason = closeCode;
    const kill = setTimeout(() => link.ws.terminate(), this.closeGraceMs);
    kill.unref?.();
    link.ws.once("close", () => clearTimeout(kill));
    try {
      link.ws.close(closeCode);
    } catch {
      link.ws.terminate();
    }
    this.#gone(link);
  }

  #gone(link) {
    if (link.ended) return;
    link.ended = true;
    this.timers.clearTimeout(link.ping);
    this.timers.clearTimeout(link.helloTimer);
    link.mux.close(offline(OFFLINE_REASONS[link.reason]));
    const current = this.#links.get(link.id) === link;
    if (current) this.#links.delete(link.id);
    // An update this link never confirmed is not under way any more.
    const offer = this.#offers.get(link.id);
    if (offer?.link === link && !offer.accepted && !offer.problem)
      this.#offers.delete(link.id);
    if (link.hello) {
      // The last contact is written now, whatever the once-a-minute rule says.
      this.#seen(link, { force: true });
      this.#tell(link.id, null);
      const had = link.found.clear();
      if (current) for (const kind of had) this.#found.tell(kind, link.id, []);
    }
    if (current || link.hello) this.changed();
  }

  #tell(bridgeId, connection) {
    for (const listener of [...this.#listeners]) {
      try {
        listener(bridgeId, connection);
      } catch (error) {
        this.log(
          `Device bridge ${bridgeId}: a listener failed (${error?.code || "error"})`,
        );
      }
    }
  }
}
