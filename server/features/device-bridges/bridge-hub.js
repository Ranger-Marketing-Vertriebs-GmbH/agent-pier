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
 * `changed()` hears every change of the view; `onConnection` listeners hear a link
 * that said hello (`connection`) and its end (`null`).
 */
const OFFLINE_REASONS = {
  [CLOSE.unpaired]: "DEVICE_BRIDGE_UNPAIRED",
};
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
  constructor({
    store,
    now = Date.now,
    timers = globalThis,
    changed = () => {},
    pingMs = 30_000,
    helloMs = 10_000,
    closeGraceMs = 1000,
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

  /** Closes the link of `bridgeId` with `closeCode` (4003 after an unpair). */
  disconnect(bridgeId, closeCode = CLOSE.normal) {
    const link = this.#links.get(bridgeId);
    if (link) this.#end(link, closeCode);
  }

  /** Every paired bridge with what its link (or its last hello) says. */
  view() {
    return this.store.list().map((bridge) => {
      const live = this.connection(bridge.id);
      const hello = live?.hello ?? this.#known.get(bridge.id) ?? null;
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
        update: hello?.update ?? null,
      };
    });
  }

  /** Forgets what the last hello of an unpaired bridge said. */
  forget(bridgeId) {
    this.#known.delete(bridgeId);
  }

  /** Every link closes with 1001 (the server stops). */
  close() {
    for (const link of [...this.#links.values()]) this.#end(link, CLOSE.stopping);
  }

  #hello(link, message) {
    if (link.hello) {
      this.#end(link, CLOSE.protocol);
      return undefined;
    }
    this.timers.clearTimeout(link.helloTimer);
    link.hello = helloSummary(message);
    this.#known.set(link.id, link.hello);
    this.#seen(link);
    const welcome = { bridgeId: link.id, protocol: PROTOCOL_MAJOR };
    this.#tell(link.id, this.connection(link.id));
    this.changed();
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
    if (link.hello) {
      // The last contact is written now, whatever the once-a-minute rule says.
      this.#seen(link, { force: true });
      this.#tell(link.id, null);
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
