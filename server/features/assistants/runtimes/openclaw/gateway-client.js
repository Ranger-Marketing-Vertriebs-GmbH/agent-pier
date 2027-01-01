import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import net from "node:net";
import tls from "node:tls";
import https from "node:https";
import WebSocket from "ws";
import { gatewayHandshake, gatewayError } from "./gateway-protocol.js";
import { readGatewayPin } from "./gateway-tls.js";
import { claimGatewayOwnerName } from "./gateway-owner-name.js";
import {
  refusedBeforeDispatch,
  refusedPreparationChanged,
  refusedSessionChanged,
  repeating,
} from "./gateway-retry.js";

// The token is a bearer secret, so only a Gateway holding the private key of the
// certificate in our private runtime folder may receive it. The pin is re-read on
// every connection so a regenerated certificate takes effect after restarts.
// `handshake` records whether TCP connected and whether TLS completed: anything
// that fails in between is a foreign listener, not a Gateway still starting.
function pinnedSocket(url, certPath, handshake) {
  if (!/^wss:\/\//.test(url) || !certPath) throw gatewayError("ENDPOINT_UNTRUSTED");
  let pin;
  try {
    pin = readGatewayPin(certPath);
  } catch {
    throw gatewayError("ENDPOINT_UNTRUSTED");
  }
  return new WebSocket(url, {
    maxPayload: 16 * 1024 * 1024,
    // As ws's own TLS connector, plus the handshake phase.
    createConnection: (options) => {
      const socket = tls.connect({
        ...options,
        path: undefined,
        servername: net.isIP(options.host) ? "" : options.servername || options.host,
      });
      socket.once("connect", () => (handshake.connected = true));
      socket.once("secureConnect", () => (handshake.secured = true));
      return socket;
    },
    ca: pin.cert,
    rejectUnauthorized: true,
    checkServerIdentity: (_host, certificate) =>
      certificate?.fingerprint256 === pin.fingerprint
        ? undefined
        : gatewayError("ENDPOINT_UNTRUSTED"),
  });
}

// The first sessions.create of a Gateway process loads OpenClaw's session handlers
// and their module graph lazily, after a fresh install without a warm compile
// cache: about 1 s on a fast host, more than 10 s on a slow or busy one (AGENTPIER-50
// on Intel macOS runners); later calls take milliseconds. Waiting is the only safe
// option: a timed-out create leaves it unknown whether the session exists.
export const sessionCreateTimeoutMs = 60000;
// agents.create is answered once the Gateway applied the new entry. A fresh
// install's first one, right after the start, takes about 0.6 times as long as that
// start took on every platform (2026.11.13: 4 s on Linux x64, 7 s on macOS arm64
// runners, 13 to 22 s on Intel macOS runners), and more than 30 s on an Intel runner
// whose start took 39 s or more instead of 20 to 35 s. Like a session, a timed-out
// create leaves it unknown whether the agent exists, so it gets a session's budget.
export const agentCreateTimeoutMs = 60000;
// agents.delete on 2026.11.3 is answered once the active Gateway applied it, after it
// drained the agent's work and databases and removed its cron jobs: about 0.7 s on a
// fast host (0.3 s on 2026.10.9), 5 s throttled to efficiency cores, more than the
// default 10 s on slow macOS runners and under full CPU load. A timed-out delete runs
// on in the Gateway and stays pending in AgentPier. Only an archived agent is deleted,
// so no turn of it can hold the answer. config.patch keeps the default: one that
// reloads a plugin is answered only after the turns using it, and a save during a
// turn times out and is converged later (assistant-dreaming-rollback-cross-version.test.js).
export const agentDeleteTimeoutMs = 30000;
// OpenClaw 2026.10.7 refuses a session of an agent whose database it has not
// admitted with UNAVAILABLE and the refusal as `details` (agent-admission.js).
const admissionCodes = /^agent-database-[a-z-]{1,60}$/;
// OpenClaw 2026.11.6 answers a configuration write it persisted but did not apply as
// UNAVAILABLE: config.patch and config.apply "… persisted but was not applied to the
// active Gateway (<outcome>) …" with the persisted hash, agents.create, .update and
// .delete "Agent configuration was saved but its application to the active Gateway
// was not confirmed (<outcome>) …". "unclaimed": its config reloader, which starts
// only after the Gateway reports ready, did not take the write; it then applies the
// persisted file on its own (live-patch.js).
const notApplied =
  /(?:persisted but was not applied to the active Gateway|saved but its application to the active Gateway was not confirmed) \(([a-z-]{1,40})\)/;
export const persistedWrite = (error) => {
  const hash = error?.details?.persistedConfig?.hash;
  const outcome =
    error?.code === "UNAVAILABLE" && typeof error.message === "string"
      ? notApplied.exec(error.message)?.[1]
      : undefined;
  if (!outcome) return {};
  return {
    persisted: {
      outcome,
      ...(typeof hash === "string" && hash.length <= 200 && { hash }),
    },
  };
};
const admissionRefusal = (error) =>
  error?.code === "UNAVAILABLE" &&
  admissionCodes.test(error.details?.code) &&
  typeof error.details.agentId === "string" &&
  error.details.agentId.length <= 200
    ? { admissionRefusal: { agentId: error.details.agentId, code: error.details.code } }
    : {};
// Every refusal with the Gateway's own reason, for the native contracts' log only
// (tests/helpers/gateway-refusals.js): the reason may carry host paths, so it is not
// on the error, and nothing in the product may subscribe, log or show it.
export const gatewayRefusals = "agentpier:gateway-refusal";
const refusalChannel = channel(gatewayRefusals);
// What GatewayClient.download may read: OpenClaw's managed outgoing media.
const downloadPaths = ["/api/chat/media/outgoing/"];

export class GatewayClient extends EventEmitter {
  constructor({
    url,
    token,
    certPath,
    timeoutMs = 10000,
    caps = [],
    ownerNameTimeoutMs = Math.min(timeoutMs, 5000),
    ownerNameRetryMs = 250,
  }) {
    super();
    Object.assign(this, { url, token, certPath, timeoutMs, caps });
    Object.assign(this, { ownerNameTimeoutMs, ownerNameRetryMs });
    this.pending = new Map();
    // Requests that timed out but whose caller still wants a late answer (onLate).
    this.late = new Map();
    this.ready = false;
  }
  async connect() {
    if (this.ready) return;
    this.close();
    const handshake = { connected: false, secured: false };
    const ws = (this.ws = pinnedSocket(this.url, this.certPath, handshake));
    // Ends the waits of repeated requests once this connection closes.
    const lifetime = (this.lifetime = new AbortController());
    await new Promise((resolve, reject) => {
      let challenged = false;
      // close() ends a pending connect at once, e.g. when the Gateway process exits.
      this.abortConnect = () => {
        clearTimeout(timer);
        reject(gatewayError());
      };
      const timer = setTimeout(() => {
        reject(gatewayError("TIMEOUT"));
        ws.terminate();
      }, this.timeoutMs);
      const fail = (error) => {
        clearTimeout(timer);
        reject(
          gatewayError(
            (handshake.connected && !handshake.secured) ||
              /CERT|SELF_SIGNED|ENDPOINT_UNTRUSTED|^ERR_SSL|^EPROTO$/.test(error?.code)
              ? "ENDPOINT_UNTRUSTED"
              : undefined,
          ),
        );
      };
      ws.on("error", fail);
      ws.on("close", () => {
        lifetime.abort();
        if (this.ws !== ws) return;
        fail();
        this.ready = false;
        this.rejectPending();
        this.emit("disconnected");
      });
      ws.on("message", (bytes) => {
        let frame;
        try {
          frame = JSON.parse(String(bytes));
        } catch {
          return;
        }
        if (frame.type === "res") {
          const pending = this.pending.get(frame.id);
          if (!pending) return this.answeredLate(frame);
          // Gateway may acknowledge a long-running RPC before its final response.
          if (frame.payload?.status === "accepted" && pending.final) return;
          clearTimeout(pending.timer);
          this.pending.delete(frame.id);
          if (!frame.ok && refusalChannel.hasSubscribers) {
            const { code, message, retryable } = frame.error || {};
            refusalChannel.publish({ method: pending.method, code, message, retryable });
          }
          if (frame.ok) pending.resolve(frame.payload);
          else
            // `answered` separates a Gateway reply from a local transport failure.
            pending.reject(
              Object.assign(
                gatewayError(
                  /^[A-Z_]{1,60}$/.test(frame.error?.code)
                    ? frame.error.code
                    : "RPC_FAILED",
                ),
                {
                  answered: true,
                  // The refused method, for logs and test failures (as on a timeout).
                  method: pending.method,
                  // OpenClaw marks an answer that did nothing and may be repeated
                  // (sessions.create while its model catalog loads, 2026.10.3).
                  // An explicit false says it did nothing and repeating will not help.
                  ...(typeof frame.error?.retryable === "boolean"
                    ? { retryable: frame.error.retryable }
                    : {}),
                  // How long the Gateway asks a retryable refusal to wait, such as
                  // its control-plane write budget (30 config.patch a minute per
                  // connection, OpenClaw 2026.10).
                  // Refused before dispatch: repeating it cannot run it twice.
                  ...(refusedBeforeDispatch(frame.error) ? { beforeDispatch: true } : {}),
                  // The session changed between authorization and admission
                  // (OpenClaw 2026.11.6): a keyed sessions.send may go again.
                  ...(refusedSessionChanged(frame.error) ? { sessionChanged: true } : {}),
                  // The configuration changed while the send prepared its session
                  // (OpenClaw 2026.12.18): the same, and the marker replaces the text.
                  ...(refusedPreparationChanged(frame.error)
                    ? { preparationChanged: true }
                    : {}),
                  ...(Number.isFinite(frame.error?.retryAfterMs) &&
                  frame.error.retryAfterMs >= 0
                    ? { retryAfterMs: frame.error.retryAfterMs }
                    : {}),
                  // An agent the Gateway has not admitted (agent-admission.js): its id
                  // and refusal code only, never the reason or the paths.
                  ...admissionRefusal(frame.error),
                  // The Gateway's reason, only for callers that must tell one
                  // INVALID_REQUEST from another (a stale base hash); never
                  // logged or shown.
                  ...(frame.error?.code === "INVALID_REQUEST" &&
                  !refusedPreparationChanged(frame.error) &&
                  typeof frame.error.message === "string"
                    ? { remoteMessage: frame.error.message.slice(0, 300) }
                    : {}),
                  // OpenClaw answers an error its handler threw as UNAVAILABLE with
                  // "<class name>: <message> <- <causes>". Only the class name is
                  // kept: it tells a refusal before any write from other failures
                  // (session-create.js); the text may carry host paths.
                  ...(frame.error?.code === "UNAVAILABLE" &&
                  /^[A-Z][A-Za-z]{0,80}Error(?=: )/.test(frame.error.message)
                    ? { remoteError: frame.error.message.split(":", 1)[0] }
                    : {}),
                  // A configuration write OpenClaw persisted but did not apply yet
                  // (live-patch.js): the hash it persisted and why, never the config.
                  ...persistedWrite(frame.error),
                  // A short state word a plugin names in its refusal's details (the
                  // memory wiki's `rebuilding`, `compile-required`).
                  ...(typeof frame.error?.details?.state === "string" &&
                  /^[a-z][a-z-]{0,39}$/.test(frame.error.details.state)
                    ? { detailState: frame.error.details.state }
                    : {}),
                  // The stable reason code of a refusal's details (a question's
                  // QUESTION_NOT_FOUND, openclaw-questions.js): a code, never text.
                  ...(typeof frame.error?.details?.reason === "string" &&
                  /^[A-Z][A-Z_]{2,60}$/.test(frame.error.details.reason)
                    ? { detailReason: frame.error.details.reason }
                    : {}),
                  // A plugin method's failure whose whole message is a stable code
                  // (team-plugin/chat-title.js): no text, so it may be logged.
                  ...(frame.error?.code === "UNAVAILABLE" &&
                  /^[A-Z][A-Z_]{2,60}$/.test(frame.error.message)
                    ? { remoteCode: frame.error.message }
                    : {}),
                },
              ),
            );
        } else if (frame.type === "event") {
          if (frame.event === "connect.challenge" && !challenged) {
            challenged = true;
            this.request("connect", gatewayHandshake(this.token, this.caps))
              .then(async (hello) => {
                if (hello?.protocol !== 4) throw gatewayError("PROTOCOL_MISMATCH");
                const features = hello?.features || {};
                this.features = {
                  methods: new Set(
                    Array.isArray(features.methods) ? features.methods : [],
                  ),
                  events: new Set(Array.isArray(features.events) ? features.events : []),
                };
                clearTimeout(timer);
                // Before the connection is ready, so before call() lets a turn
                // through: the sender's name is AgentPier's (gateway-owner-name.js).
                // A failure fails this connect; the start and the reconnect repeat
                // it within their own bounds and report OWNER_NAME otherwise.
                await claimGatewayOwnerName({
                  request: (method, params) =>
                    this.request(method, params, { timeoutMs: this.ownerNameTimeoutMs }),
                  supports: (method) => this.features.methods.has(method),
                  retryMs: this.ownerNameRetryMs,
                });
                if (this.ws !== ws) throw gatewayError();
                this.ready = true;
                resolve();
              })
              .catch((error) => {
                clearTimeout(timer);
                reject(error);
                ws.terminate();
              });
          } else this.emit("event", frame);
        }
      });
    });
  }
  // A refusal that cannot have run anything is asked again (gateway-retry.js).
  call(method, params = {}, options = {}) {
    if (!this.ready) return Promise.reject(gatewayError());
    // Repeats only on this connection, while it is ready (see gateway-retry.js).
    const { ws, lifetime } = this;
    return repeating(
      method,
      (timeoutMs) => this.request(method, params, { ...options, timeoutMs }),
      {
        timeoutMs: options.timeoutMs ?? this.timeoutMs,
        keyed: typeof params?.idempotencyKey === "string" && params.idempotencyKey !== "",
        current: () => this.ready && this.ws === ws,
        signal: lifetime?.signal,
      },
    );
  }
  // `onLate(ok, payload)`: the answer to a request that timed out, if one arrives on
  // the same connection within `lateMs` (a sessions.send acknowledged late proves its
  // run, conversation-turns.js). Called at most once; never for a closed connection.
  request(
    method,
    params,
    { timeoutMs = this.timeoutMs, final = false, onLate, lateMs = 300000 } = {},
  ) {
    return new Promise((resolve, reject) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return reject(gatewayError());
      const id = randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (typeof onLate === "function") {
          const expiry = setTimeout(() => this.late.delete(id), lateMs);
          expiry.unref?.();
          this.late.set(id, { onLate, expiry });
        }
        // The method names the call that went unanswered in logs and test failures.
        reject(Object.assign(gatewayError("TIMEOUT"), { method, timeoutMs }));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, final, method });
      this.ws.send(JSON.stringify({ type: "req", id, method, params }), (error) => {
        if (!error) return;
        clearTimeout(timer);
        this.pending.delete(id);
        reject(gatewayError());
      });
    });
  }
  /**
   * A further WebSocket to this Gateway, pinned like the RPC connection, for a
   * single-use path such as a browser screencast ticket's `wsPath`.
   */
  openStream(wsPath) {
    if (typeof wsPath !== "string" || !wsPath.startsWith("/") || wsPath.startsWith("//"))
      throw gatewayError("RPC_FAILED");
    const url = new URL(wsPath, this.url);
    // A path like "/\\evil" would resolve to another host; it stays on the Gateway.
    if (
      url.host !== new URL(this.url).host ||
      url.protocol !== new URL(this.url).protocol
    )
      throw gatewayError("RPC_FAILED");
    return pinnedSocket(url.href, this.certPath, { connected: false, secured: false });
  }
  /**
   * OpenClaw 2026.11.6 accepts connections before its startup settled and starts its
   * config reloader only then: a configuration write in between is left unclaimed
   * and can wedge the reloader's first reconciliation ("config reload superseded"
   * without end). So a start waits while `/startupz` answers 503, until `deadline`
   * or until `live()` turns false; a Gateway still starting then is used as before.
   */
  async settleStartup({ deadline, pollMs = 250, live = () => true }) {
    while (
      !this.closed &&
      live() &&
      !(await this.startupSettled()) &&
      Date.now() + pollMs < deadline
    )
      await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  /**
   * Whether the Gateway's unauthenticated startup check (`/startupz`, pinned like the
   * RPC connection) no longer answers a server error (503 while it starts). Any other
   * answer, no answer within `timeoutMs` or a failed request counts as settled: the
   * RPC connection already stands, and only a starting Gateway is waited for.
   */
  startupSettled({ timeoutMs = 2000 } = {}) {
    let pin;
    try {
      pin = readGatewayPin(this.certPath);
    } catch {
      return Promise.resolve(true);
    }
    const url = new URL("/startupz", this.url.replace(/^wss:/, "https:"));
    return new Promise((resolve) => {
      const request = https.get(
        url,
        {
          ca: pin.cert,
          rejectUnauthorized: true,
          servername: net.isIP(url.hostname) ? "" : url.hostname,
          checkServerIdentity: (_host, certificate) =>
            certificate?.fingerprint256 === pin.fingerprint
              ? undefined
              : gatewayError("ENDPOINT_UNTRUSTED"),
          timeout: timeoutMs,
        },
        (response) => {
          response.resume();
          resolve(!(response.statusCode >= 500));
        },
      );
      request.on("timeout", () => request.destroy());
      request.on("error", () => resolve(true));
    });
  }
  /**
   * Reads one file the Gateway serves on its own HTTPS origin (a managed media path
   * with its short-lived ticket, as artifacts.download returns it), pinned like the
   * RPC connection and bounded to `maxBytes`. Never sends the Gateway token.
   */
  download(urlPath, { maxBytes, timeoutMs = 30000 } = {}) {
    if (
      typeof urlPath !== "string" ||
      !urlPath.startsWith("/") ||
      urlPath.startsWith("//")
    )
      return Promise.reject(gatewayError("RPC_FAILED"));
    const base = new URL(this.url.replace(/^wss:/, "https:"));
    const url = new URL(urlPath, base);
    // Only managed media paths, checked after resolution (no "..", no other origin).
    if (
      url.host !== base.host ||
      url.protocol !== "https:" ||
      !downloadPaths.some((prefix) => url.pathname.startsWith(prefix))
    )
      return Promise.reject(gatewayError("RPC_FAILED"));
    let pin;
    try {
      pin = readGatewayPin(this.certPath);
    } catch {
      return Promise.reject(gatewayError("ENDPOINT_UNTRUSTED"));
    }
    return new Promise((resolve, reject) => {
      const request = https.get(
        url,
        {
          ca: pin.cert,
          rejectUnauthorized: true,
          servername: net.isIP(url.hostname) ? "" : url.hostname,
          checkServerIdentity: (_host, certificate) =>
            certificate?.fingerprint256 === pin.fingerprint
              ? undefined
              : gatewayError("ENDPOINT_UNTRUSTED"),
          timeout: timeoutMs,
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            return reject(gatewayError("RPC_FAILED"));
          }
          const chunks = [];
          let size = 0;
          response.on("data", (chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
              request.destroy();
              return reject(
                Object.assign(gatewayError("RPC_FAILED"), { tooLarge: true }),
              );
            }
            chunks.push(chunk);
          });
          response.on("end", () =>
            resolve({
              body: Buffer.concat(chunks),
              type: String(response.headers["content-type"] || ""),
            }),
          );
          response.on("error", () => reject(gatewayError("RPC_FAILED")));
        },
      );
      request.on("timeout", () => request.destroy(gatewayError("RPC_FAILED")));
      request.on("error", (error) =>
        reject(error?.code === "ENDPOINT_UNTRUSTED" ? error : gatewayError("RPC_FAILED")),
      );
    });
  }
  supports(method) {
    return !!this.features?.methods.has(method);
  }
  subscribe(listener) {
    this.on("event", listener);
    return () => this.off("event", listener);
  }
  answeredLate(frame) {
    const late = this.late.get(frame.id);
    if (!late) return;
    clearTimeout(late.expiry);
    this.late.delete(frame.id);
    try {
      late.onLate(frame.ok === true, frame.ok ? frame.payload : undefined);
    } catch {
      /* A late answer is evidence only; its handler never breaks the connection. */
    }
  }
  rejectPending() {
    for (const { expiry } of this.late.values()) clearTimeout(expiry);
    this.late.clear();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(
        Object.assign(Error("Assistant Gateway closed."), {
          code: "CLOSED",
          status: 503,
        }),
      );
    }
    this.pending.clear();
  }
  close() {
    this.lifetime?.abort();
    const abort = this.abortConnect;
    this.abortConnect = null;
    abort?.();
    this.ready = false;
    this.features = undefined;
    this.rejectPending();
    if (this.ws) {
      this.ws.removeAllListeners("message");
      this.ws.terminate();
      this.ws = null;
    }
  }
}
