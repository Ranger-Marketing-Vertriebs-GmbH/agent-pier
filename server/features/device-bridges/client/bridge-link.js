import { Mux } from "../protocol/mux.js";
import { CLOSE, PROTOCOL_MAJOR } from "../protocol/constants.js";
import { bridgeError } from "../protocol/frames.js";
import { checkToken } from "./bridge-api.js";
import {
  clearState,
  linkUrl,
  readConfig,
  writeConfig,
  writeState,
} from "./bridge-home.js";
import {
  LOCAL_NETWORK_BLOCKED,
  localNetworkBlocked,
  localNetworkHint,
} from "./local-network.js";

/*
 * The device bridge's link to AgentPier: dial `/bridge/connect` with the token,
 * say hello, keep the link alive, and dial again after it ends.
 *
 * - The WebSocket is Node's own (no Origin header). Its address follows the paired
 *   URL: wss:// for https, ws:// for http.
 * - Backoff between dials: 2, 4, 8, 16, then 30 s, each plus up to 20 % jitter;
 *   back to 2 s after a welcome, except when the link was replaced by another one
 *   of the same token (4001): two copies then back off further each time instead
 *   of knocking each other off every 2 s.
 * - Heartbeat: from the open, every `heartbeatMs` (30 s) a `ping` request; no answer
 *   within `heartbeatTimeoutMs` (10 s) ends the link, as a dead network would. So
 *   an open socket that never gets its welcome ends too.
 * - Unpaired: close code 4003, or a refused handshake whose token AgentPier no
 *   longer knows (checkToken answers 401 DEVICE_BRIDGE_UNAUTHORIZED; any other 401,
 *   say a router with a login now at that address, is a network failure). The
 *   config keeps the address but drops the token, autostart goes off, and the link
 *   resolves "unpaired" and never dials again. A config re-paired meanwhile (a new
 *   token) is used instead.
 * - Each dial reads the config again, so a re-pair or `autoupdate` is picked up.
 * - state.json names this process while it runs (so a second `start` refuses) and
 *   says online from the welcome to the end of the link; at the end it names none.
 * - On macOS, a dial to a local network address whose token check fails with
 *   EHOSTUNREACH is Local Network privacy (local-network.js): the hint is logged
 *   once, and state.json says `problem: LOCAL_NETWORK_BLOCKED` until AgentPier
 *   answers again; the link never stops dialing for it.
 *
 * Hooks for later parts: `hello()` adds fields to the hello (hash, update state,
 * capabilities); `handlers.open(channel, message, link)` accepts channels the server
 * opens; `handlers.messages[type](message, link)` hears application messages;
 * `onWelcome(link, welcome)` runs after each welcome; `link.ended` settles when the
 * link ends; `link.finish(result)` ends that link and resolves runLink with `result`.
 * `restart` (an AbortSignal) ends whatever link is current, or the wait for the next
 * dial, and resolves runLink "updated" (a self-update, bridge-updater.js): the new
 * file is in place even when the link it was asked on dropped meanwhile.
 */
export const BACKOFF_MS = Object.freeze({ first: 2000, max: 30_000 });

const paired = (config) =>
  !!config && !config.unpaired && typeof config.token === "string";
const why = (error) => error?.code || error?.name || "error";

/** Resolves "unpaired", "stopped" or what a handler passed to `link.finish`. */
export async function runLink({
  home,
  config,
  autostart,
  hello = () => ({}),
  handlers = {},
  onWelcome,
  WebSocketImpl = globalThis.WebSocket,
  fetch = globalThis.fetch,
  timers = globalThis,
  now = Date.now,
  log = (line) => console.error(line),
  signal,
  restart,
  heartbeatMs = 30_000,
  heartbeatTimeoutMs = 10_000,
  random = Math.random,
  platform = process.platform,
}) {
  let current = config;
  let hinted = false;
  let blocked = false;
  let delay = BACKOFF_MS.first;
  const offline = () => {
    try {
      writeState(home, { online: false });
    } catch (error) {
      log(`Could not write the bridge state (${why(error)}).`);
    }
  };
  const sleep = (ms) =>
    new Promise((resolve) => {
      const timer = timers.setTimeout(done, ms);
      function done() {
        signal?.removeEventListener("abort", done);
        restart?.removeEventListener("abort", done);
        timers.clearTimeout(timer);
        resolve();
      }
      signal?.addEventListener("abort", done, { once: true });
      restart?.addEventListener("abort", done, { once: true });
    });
  const finished = (result) => {
    try {
      clearState(home);
    } catch {}
    return result;
  };
  offline();
  for (;;) {
    if (signal?.aborted) return finished("stopped");
    if (restart?.aborted) return finished("updated");
    const latest = readConfig(home);
    if (latest?.unpaired) return finished("unpaired");
    if (paired(latest)) current = latest;
    const outcome = await dial({
      config: current,
      home,
      hello,
      handlers,
      onWelcome,
      WebSocketImpl,
      timers,
      now,
      log,
      signal,
      restart,
      heartbeatMs,
      heartbeatTimeoutMs,
    });
    if (outcome.result) return finished(outcome.result);
    if (restart?.aborted && !signal?.aborted) return finished("updated");
    if (outcome.welcomed && outcome.code !== CLOSE.replaced) delay = BACKOFF_MS.first;
    // A welcome wrote the state afresh.
    if (outcome.welcomed) blocked = false;
    let gone = outcome.code === CLOSE.unpaired;
    if (!outcome.opened && !signal?.aborted) {
      const check = await checkToken(fetch, current.url, current.token);
      gone = check.status === 401 && check.error === "DEVICE_BRIDGE_UNAUTHORIZED";
      // The block ends the moment the owner allows "node", without a restart: the
      // link keeps dialing with its backoff, and the problem goes as soon as
      // AgentPier answers again (here, or at the next welcome).
      const blockedNow = localNetworkBlocked({
        platform,
        url: current.url,
        cause: check.cause,
        address: check.address,
      });
      if (blockedNow !== blocked) {
        if (blockedNow && !hinted) log(localNetworkHint(current.url));
        hinted ||= blockedNow;
        blocked = blockedNow;
        try {
          writeState(home, {
            online: false,
            ...(blocked && { problem: LOCAL_NETWORK_BLOCKED }),
          });
        } catch (error) {
          log(`Could not write the bridge state (${why(error)}).`);
        }
      }
      if (check.status === 403)
        log(`AgentPier at ${current.url} refused this computer's address (403).`);
    }
    if (gone) {
      const fresh = readConfig(home);
      if (paired(fresh) && fresh.token !== current.token) {
        log("Paired again meanwhile; connecting with the new pairing.");
        current = fresh;
        continue;
      }
      await markUnpaired(home, autostart, log, current.token);
      log(
        `AgentPier at ${current.url} unpaired this computer. The bridge stops and does ` +
          "not start by itself any more. Pair again with: agentpier-device-bridge pair <code>",
      );
      return finished("unpaired");
    }
    if (signal?.aborted) return finished("stopped");
    const wait = delay + Math.floor(random() * delay * 0.2);
    log(
      `${outcome.opened ? `Disconnected (${outcome.code})` : `Could not connect to ${current.url}`}; ` +
        `trying again in ${Math.round(wait / 100) / 10} s.`,
    );
    await sleep(wait);
    delay = Math.min(delay * 2, BACKOFF_MS.max);
  }
}

/**
 * Drops the refused token (keeping the address and settings) and turns autostart
 * off. A config that holds another token by now was paired again and stays.
 */
export async function markUnpaired(home, autostart, log, refused) {
  const config = readConfig(home);
  if (paired(config) && config.token !== refused) return;
  if (config && !config.unpaired) {
    const { token: _token, bridgeId: _id, ...kept } = config;
    try {
      writeConfig(home, { ...kept, unpaired: true });
    } catch (error) {
      log(`Could not note the unpairing in the config (${why(error)}).`);
    }
  }
  try {
    // The running bridge is itself what autostart started: it exits 0 by itself,
    // so autostart is only switched off, not asked to stop it.
    await autostart?.off({ stop: false });
  } catch (error) {
    log(`Could not turn autostart off (${why(error)}).`);
  }
}

/**
 * One link, from the dial to its end. Resolves `{ opened, welcomed, code }`, or
 * `{ result }` when it was stopped (`signal`) or finished by a handler.
 */
function dial(options) {
  const { config, home, hello, handlers, onWelcome, WebSocketImpl, timers, now, log } =
    options;
  const { signal, restart, heartbeatMs, heartbeatTimeoutMs } = options;
  return new Promise((resolve) => {
    let opened = false;
    let welcomed = false;
    let settled = false;
    let beat = null;
    let ended;
    const closed = new Promise((resolve) => (ended = resolve));
    const ws = new WebSocketImpl(linkUrl(config.url), {
      headers: { authorization: `Bearer ${config.token}` },
    });
    ws.binaryType = "arraybuffer";
    const mux = new Mux({
      side: "client",
      send: (frame) => {
        if (ws.readyState === 1) ws.send(frame);
      },
      bufferedAmount: () => ws.bufferedAmount,
      onOpen: handlers.open
        ? (channel, message) => handlers.open(channel, message, link)
        : undefined,
      timers: {
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
        setImmediate: timers.setImmediate ?? globalThis.setImmediate,
        clearImmediate: timers.clearImmediate ?? globalThis.clearImmediate,
      },
      onError: (error) => log(`A bridge handler failed (${why(error)}).`),
    });
    const settle = (outcome) => {
      if (settled) return;
      settled = true;
      timers.clearTimeout(beat);
      signal?.removeEventListener("abort", stop);
      restart?.removeEventListener("abort", restartNow);
      mux.close(bridgeError("DEVICE_BRIDGE_OFFLINE"));
      ended();
      if (welcomed)
        try {
          writeState(home, { online: false });
        } catch {}
      resolve(outcome);
    };
    // Ends the link without waiting for the peer's close frame: a dead peer never
    // sends one.
    const end = (code, outcome) => {
      try {
        ws.close(code);
      } catch {}
      settle(outcome);
    };
    const link = {
      mux,
      config,
      /** Settles when this link ended, however it ended. */
      ended: closed,
      /** Ends the link; runLink resolves `result`. */
      finish: (result) => end(CLOSE.normal, { result }),
    };
    function stop() {
      end(CLOSE.normal, { result: "stopped" });
    }
    function restartNow() {
      end(CLOSE.normal, { result: "updated" });
    }
    if (signal?.aborted) return stop();
    if (restart?.aborted) return restartNow();
    signal?.addEventListener("abort", stop, { once: true });
    restart?.addEventListener("abort", restartNow, { once: true });
    const heartbeat = () => {
      beat = timers.setTimeout(() => {
        mux.request({ t: "ping" }, { timeoutMs: heartbeatTimeoutMs }).then(
          () => !settled && heartbeat(),
          (error) => {
            if (settled) return;
            // Any answer, even a refusal, proves the link lives.
            if (error?.code !== "DEVICE_BRIDGE_TIMEOUT") return heartbeat();
            log("AgentPier stopped answering; reconnecting.");
            end(CLOSE.normal, { opened, welcomed, code: 1006 });
          },
        );
      }, heartbeatMs);
    };
    for (const [type, handler] of Object.entries(handlers.messages ?? {}))
      mux.onMessage(type, (message) => handler(message, link));
    mux.onMessage("welcome", (message) => {
      if (welcomed) return;
      welcomed = true;
      try {
        writeState(home, {
          online: true,
          since: now(),
          bridgeId: message.bridgeId,
          // The version this process runs, for the `update` command.
          ...(typeof said.hash === "string" && { hash: said.hash }),
          ...(typeof said.node === "string" && { node: said.node }),
        });
      } catch (error) {
        log(`Could not write the bridge state (${why(error)}).`);
      }
      log(`Connected to ${config.url} as ${message.bridgeId}.`);
      onWelcome?.(link, message);
    });
    let said = {};
    ws.onopen = () => {
      opened = true;
      said = hello(config);
      mux.send({ ...said, t: "hello", protocol: PROTOCOL_MAJOR });
      heartbeat();
    };
    ws.onmessage = (event) => {
      try {
        mux.receive(
          typeof event.data === "string" ? event.data : Buffer.from(event.data),
        );
      } catch (error) {
        log(`AgentPier sent a frame this bridge does not understand (${why(error)}).`);
        end(CLOSE.protocol, { opened, welcomed, code: CLOSE.protocol });
      }
    };
    ws.onerror = () => {};
    ws.onclose = (event) => settle({ opened, welcomed, code: event.code });
  });
}
