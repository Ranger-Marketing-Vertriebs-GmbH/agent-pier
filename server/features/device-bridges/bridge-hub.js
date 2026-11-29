import { BRIDGE_BUNDLE } from "./bridge-files.js";
import { foundView, phoneList, routeOf } from "./bridge-phones.js";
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
 * Self-update: a bridge runs the version whose hash its hello names; AgentPier's
 * is `target(origin)`, the hash of the bundle it serves at the origin the link came
 * in on (bridge-files.js), which is what the bridge downloads from its paired URL.
 * The hub asks a bridge to update with the request `{ t: "update", hash, url }`
 * (`url` is the bundle's path) when
 * - its hash differs from the target, and it has one (a development build has none),
 * - its hello says `autoUpdate`,
 * - the target is not the hash that failed on it (`update.failedHash`),
 * - the target was not asked of this link before, and
 * - it is idle (`idle(bridgeId)`, bridge-idle.js `bridgeIdleAt`): at the hello, or
 *   later at the first change that makes it idle (`offerUpdates()`, called on every
 *   change of the devices), or when its last use is `busyMs` old (one timer for the
 *   earliest such time; a bridge busy for another reason is looked at again after
 *   `recheckMs`, besides every change).
 * The request goes to a bridge of any protocol major, so an outdated one can catch
 * up. The bridge answers `{}` once the new version is in place and exits to be
 * restarted on it, or refuses with a code (DEVICE_BRIDGE_UPDATE_*).
 *
 * The view's `update` is `{ state, hash, target, failedHash, problem, probation }`,
 * `state` one of
 * - `current`: the bridge runs the target (`probation`: its first minute);
 * - `updating`: asked to update, until its next hello (or until the link ends
 *   before the bridge confirmed the new version is in place);
 * - `outdated`: another hash, and it waits to be idle, or refused the update for a
 *   reason that may pass (`problem`, say a failed download; a phone in use or a
 *   version still on probation is offered again after `recheckMs`);
 * - `failed`: the target is the hash that failed on it and was rolled back;
 * - `manual`: auto-update is off on that computer;
 * or null when nothing can be compared (no build, or a development build).
 *
 * Phones: an online bridge reports the phones it finds (`{ t: "phones", list }`,
 * bridge-phones.js). The hub keeps the latest list of each link and forgets it when
 * the link ends; `found(bridgeId)` answers it, `route(bridgeId, identity)` the adb
 * serial that phone is reached by (USB first), and the view's `found` lists them
 * with the device each was added as (`deviceIdOf(bridgeId, identity)`).
 *
 * `changed()` hears every change of the view; `onConnection` listeners hear a link
 * that said hello (`connection`) and its end (`null`); `onPhones` listeners hear
 * every new list of a bridge (`(bridgeId, list)`, `[]` when its link ended).
 */
export const BUNDLE_PATH = `/bridge/${BRIDGE_BUNDLE}`;
// Refusals that pass by themselves: the offer is made again after `recheckMs`.
const PASSING = new Set([
  "DEVICE_BRIDGE_UPDATE_IN_USE",
  "DEVICE_BRIDGE_UPDATE_PROBATION",
]);
const REFUSED_STATES = {
  DEVICE_BRIDGE_UPDATE_OFF: "manual",
  DEVICE_BRIDGE_UPDATE_FAILED_BEFORE: "failed",
};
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

const short = (value, length = 40) =>
  typeof value === "string" ? value.slice(0, length) : null;
const sha = (value) =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : null;
const code = (value) =>
  typeof value === "string" && /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ? value : null;
const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};

/** What the hub keeps of a hello: bounded strings and known shapes only. */
export function helloSummary(message) {
  const android = object(object(message.capabilities).android);
  const adb = object(android.adb);
  const update = object(message.update);
  return {
    protocol: message.protocol,
    hash: sha(message.hash),
    url: short(message.url, 300),
    os: short(message.os),
    arch: short(message.arch),
    node: short(message.node),
    autoUpdate: typeof message.autoUpdate === "boolean" ? message.autoUpdate : null,
    update: {
      state:
        typeof update.state === "string" && /^[a-z-]{1,20}$/.test(update.state)
          ? update.state
          : null,
      failedHash: sha(update.failedHash),
    },
    capabilities: {
      android:
        Object.keys(android).length === 0
          ? null
          : {
              adb:
                typeof adb.version === "string"
                  ? {
                      version: short(adb.version),
                      origin: ["system", "bundled"].includes(adb.origin)
                        ? adb.origin
                        : null,
                    }
                  : null,
              problem: code(android.problem),
            },
    },
  };
}

export class BridgeHub {
  #links = new Map();
  #known = new Map();
  #listeners = new Set();
  #phoneListeners = new Set();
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
    idle = () => -Infinity,
    recheckMs = 60_000,
    updateTimeoutMs = 300_000,
    deviceIdOf = () => null,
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
      idle,
      recheckMs,
      updateTimeoutMs,
      deviceIdOf,
      log,
    });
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
      phones: [],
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
    link.mux.onMessage("phones", (message) => this.#phones(link, message.list));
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

  /** `listener(bridgeId, phones)`; returns its removal. */
  onPhones(listener) {
    this.#phoneListeners.add(listener);
    return () => this.#phoneListeners.delete(listener);
  }

  /** The phones the online bridge `bridgeId` found, as bridge-phones.js keeps them. */
  found(bridgeId) {
    return this.connection(bridgeId) ? this.#links.get(bridgeId).phones : [];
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
        update: hello ? this.#update(bridge.id, hello, known.origin) : null,
        found: this.found(bridge.id).map((phone) =>
          foundView(phone, this.#deviceId(bridge.id, phone.identity)),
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
    try {
      return this.deviceIdOf(bridgeId, identity) ?? null;
    } catch {
      return null;
    }
  }

  // `{ t: "capabilities" }`: what the bridge can do changed after its hello (its
  // adb came up after a download); kept as the hello's, and listeners hear it.
  #capabilities(link, capabilities) {
    if (!link.hello || link.ended) return;
    const { capabilities: summary } = helloSummary({
      protocol: link.hello.protocol,
      capabilities,
    });
    link.hello = { ...link.hello, capabilities: summary };
    this.#known.set(link.id, { hello: link.hello, origin: link.origin });
    this.#tell(link.id, this.connection(link.id));
    this.changed();
  }

  // A new list of the phones the bridge of `link` found.
  #phones(link, list) {
    if (!link.hello || link.ended) return;
    link.phones = phoneList(list);
    this.#tellPhones(link.id, link.phones);
    this.changed();
  }

  #tellPhones(bridgeId, phones) {
    for (const listener of [...this.#phoneListeners]) {
      try {
        listener(bridgeId, phones);
      } catch (error) {
        this.log(
          `Device bridge ${bridgeId}: a phone listener failed (${error?.code || "error"})`,
        );
      }
    }
  }

  #targetOf(origin) {
    try {
      return sha(this.target(origin));
    } catch (error) {
      this.log(`Device bridge update: no target (${error?.code || "error"})`);
      return null;
    }
  }

  // The update state of the bridge whose last hello is `hello`, reached at `origin`.
  #update(bridgeId, hello, origin) {
    const target = this.#targetOf(origin);
    const offer = this.#offers.get(bridgeId);
    const base = {
      hash: hello.hash,
      target,
      failedHash: hello.update.failedHash,
      problem: offer?.hash === target ? offer.problem : null,
      probation: hello.update.state === "probation",
    };
    let state = null;
    if (!hello.hash || !target) state = null;
    else if (hello.hash === target) state = "current";
    else if (offer?.hash === target && !offer.problem) state = "updating";
    else if (hello.update.failedHash === target) state = "failed";
    else if (hello.autoUpdate === false) state = "manual";
    else if (offer?.hash === target) state = REFUSED_STATES[offer.problem] ?? "outdated";
    else state = "outdated";
    return { state, ...base };
  }

  // Asks the bridge of `link` to update when everything above allows it now, or
  // looks again when it may.
  #offer(link) {
    if (!link.hello || link.ended) return;
    const { state, target } = this.#update(link.id, link.hello, link.origin);
    if (state !== "outdated" || link.offered.has(target)) return;
    const at = this.idle(link.id);
    const now = this.now();
    if (at === null || at > now) {
      this.#later(at ?? now + this.recheckMs);
      return;
    }
    this.#send(link, target);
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
    const target = this.#targetOf(link.origin);
    if (!target) throw refused("DEVICE_BRIDGE_NOT_BUILT");
    if (!link.hello.hash) throw refused("DEVICE_BRIDGE_UPDATE_UNSUPPORTED");
    if (link.hello.hash === target) throw refused("DEVICE_BRIDGE_UP_TO_DATE");
    const view = () => this.view().find((bridge) => bridge.id === bridgeId);
    // Already under way on this link: asking again would only make it refuse as busy.
    const pending = this.#offers.get(bridgeId);
    if (pending?.link === link && pending.hash === target && !pending.problem)
      return view();
    if (link.hello.update.failedHash === target && !force)
      throw refused("DEVICE_BRIDGE_UPDATE_FAILED");
    this.#send(link, target, { manual: true, ...(force && { force: true }) });
    return view();
  }

  // Sends the update request for `target` on `link` and notes its answer.
  #send(link, target, extra = {}) {
    link.offered.add(target);
    // `accepted`: the bridge answered that the new version is in place.
    const offer = { hash: target, problem: null, accepted: false, link };
    this.#offers.set(link.id, offer);
    this.log(
      `Device bridge ${link.id}: asked to update to ${target.slice(0, 12)}` +
        (extra.manual ? " (by the owner)" : ""),
    );
    link.mux
      .request(
        { t: "update", hash: target, url: BUNDLE_PATH, ...extra },
        { timeoutMs: this.updateTimeoutMs },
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
            link.offered.delete(target);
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
      if (current && link.phones.length) this.#tellPhones(link.id, []);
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
