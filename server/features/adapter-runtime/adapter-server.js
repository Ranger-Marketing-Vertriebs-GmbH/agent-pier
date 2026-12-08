import http from "node:http";
import { randomUUID } from "node:crypto";
import { createTranslator } from "../protocol-adapter/translate.js";
import { resolveCapabilities } from "../protocol-adapter/capabilities.js";
import { authHeaders } from "../providers/endpoint-http.js";
import { createUpstreamClient } from "../providers/endpoint-stream.js";
import { addCounts, createAdapterCounters } from "./adapter-counters.js";
import {
  bodyLimitMessage,
  clientError,
  hostAllowed,
  readBody,
  requestPath,
  requestCounterName,
  routeFor,
  tokenMatches,
  writeRendered,
} from "./adapter-http.js";
import { handleInference } from "./adapter-request.js";
import { createRetry } from "./adapter-retry.js";
import { createDiagnosticsWriter } from "./adapter-diagnostics.js";

// Snapshot fields a crash restart continues (sums); everything else is per process.
const CONTINUED = [
  "requests",
  "unauthorized",
  "upstreamStatus",
  "errors",
  "forbidden",
  "clientDisconnects",
  "shutdownAborts",
  "dropped",
  "adjustments",
  "compactionDropped",
  "capabilityFallbacks",
  "estimatedUsage",
  "cacheReadTokens",
];

/** The configured capabilities with the predecessor's values; invalid ones are ignored. */
function learnedCapabilities(upstream, given, previous) {
  if (!previous || typeof previous !== "object") return given;
  const merged = { ...given };
  for (const name of Object.keys(resolveCapabilities(upstream, given)))
    if (Object.hasOwn(previous, name)) merged[name] = previous[name];
  try {
    resolveCapabilities(upstream, merged);
    return merged;
  } catch {
    return given;
  }
}

/**
 * How long a stream may stay silent: below the 300 s of both CLIs and of the key vault's
 * model-key forwards (vault/forwarder.mjs), so the adapter ends a silence first and says so.
 */
export const ADAPTER_IDLE_TIMEOUT_MS = 240_000;

/** Largest accepted client request body (Codex sends large requests). */
export const MAX_REQUEST_BODY_BYTES = 64 * 1024 * 1024;

/**
 * The adapter's loopback HTTP server for one session: token auth, per-client path
 * routing, one translator exchange per request and diagnostics counters. `ctx` is the
 * shared per-session context: `ctx.retry` is the capability retry, `ctx.onDone` schedules
 * the throttled diagnostics write after every request (unauthorized ones included).
 * `options.previous` is the last snapshot of a crashed predecessor of the same launch: its
 * counters are continued and its capabilities (including kept fallbacks) reused.
 */
export function createAdapterServer(config, options = {}) {
  const {
    keepaliveMs = 15_000,
    idleTimeoutMs = ADAPTER_IDLE_TIMEOUT_MS,
    maxBodyBytes = MAX_REQUEST_BODY_BYTES,
    lookup,
    now = Date.now,
    restarts = 0,
    previous = null,
  } = options;
  const client = config.clientProtocol;
  const upstream = config.upstreamProtocol;
  const secrets = [config.upstream.apiKey, config.token].filter(Boolean);
  const given = learnedCapabilities(
    upstream,
    config.capabilities,
    previous?.capabilities,
  );
  const translator = createTranslator({
    client,
    upstream,
    model: config.model,
    capabilities: given,
    thinkTagExtraction: config.thinkTagExtraction,
    // Stable per session (also across adapter restarts); random only without a session.
    sessionKey: config.sessionKey ?? randomUUID(),
    secrets,
  });
  const capabilities = resolveCapabilities(upstream, given);
  const counters = createAdapterCounters();
  const upstreamClient = createUpstreamClient({
    baseUrl: config.upstream.baseUrl,
    lookup,
  });
  const startedAt = new Date(now()).toISOString();
  const ctx = {
    client,
    upstream,
    translator,
    upstreamClient,
    secrets,
    counters,
    now,
    upstreamAuth: authHeaders(config.upstream.apiKey, config.upstream.authHeader),
    timing: { keepaliveMs, idleTimeoutMs },
    capabilities,
    keepalives: new Set(),
    // Abort functions of in-flight inference requests (shutdown aborts them).
    requests: new Set(),
    closing: false,
    setCapability(name, value) {
      translator.setCapability(name, value);
      capabilities[name] = value;
    },
    onDone: () => {},
  };
  ctx.retry = createRetry(ctx);

  let port = null;
  // Connections handed over by the supervisor (not tracked by the http server itself).
  const accepted = new Set();

  /** Answers without reading the body and closes the connection afterwards. */
  function refuse(res, kind, message) {
    res.setHeader("connection", "close");
    writeRendered(res, clientError(client, kind, message));
  }

  async function dispatch(req, res) {
    if (!hostAllowed(req.headers, port)) {
      counters.increment("forbidden");
      return refuse(res, "permission", "request not allowed");
    }
    const pathname = requestPath(req.url);
    const route =
      pathname === null ? "malformed" : routeFor(client, req.method, pathname);
    // Claude Code's probe answers before auth; it carries no token.
    if (route === "hello" && req.method === "HEAD") return void res.writeHead(200).end();
    if (!tokenMatches(config.token, req.headers)) {
      counters.increment("unauthorized");
      return refuse(res, "auth", "invalid adapter token");
    }
    if (route === "hello") return void res.writeHead(200).end();
    counters.count("requests", requestCounterName(client, pathname));
    if (route === "malformed")
      return refuse(res, "invalidRequest", "malformed request target");
    // count_tokens included: never forwarded, Claude Code then estimates locally.
    if (route !== "inference") return refuse(res, "notFound", "not found");
    const raw = await readBody(req, maxBodyBytes);
    if (raw === null)
      return refuse(res, "invalidRequest", bodyLimitMessage(maxBodyBytes));
    await handleInference(ctx, req, res, raw);
  }

  // Handlers in flight: close() lets them settle (and count) before the final write.
  const pending = new Set();
  // `httpTimeouts`: Node's headersTimeout/requestTimeout/connectionsCheckingInterval
  // (tests shorten them; the defaults reap slow or silent clients after 60 s / 300 s).
  const server = http.createServer(options.httpTimeouts ?? {}, (req, res) => {
    const handling = handle(req, res);
    pending.add(handling);
    const settled = () => pending.delete(handling);
    handling.then(settled, settled);
  });

  async function handle(req, res) {
    try {
      await dispatch(req, res);
    } catch (error) {
      if (error?.clientAborted) counters.increment("clientDisconnects");
      else {
        counters.count("errors", "adapter.internal");
        if (!res.headersSent)
          writeRendered(res, clientError(client, "server", "adapter error"));
        else res.destroy();
      }
    } finally {
      ctx.onDone();
    }
  }
  // The process never writes to stdout/stderr; malformed client requests just close.
  server.on("clientError", (_error, socket) => socket.destroy());

  function snapshot() {
    const t = translator.diagnostics();
    const c = counters.snapshot();
    const own = {
      generation: config.generation ?? null,
      startedAt,
      updatedAt: new Date(now()).toISOString(),
      route: { client, upstream },
      restarts,
      requests: c.requests,
      unauthorized: c.unauthorized,
      upstreamStatus: c.upstreamStatus,
      errors: { ...t.errors, ...c.errors },
      forbidden: c.forbidden,
      clientDisconnects: c.clientDisconnects,
      shutdownAborts: c.shutdownAborts,
      dropped: t.dropped,
      adjustments: t.adjustments,
      compactionDropped: t.dropped["input.compaction"] ?? 0,
      capabilityFallbacks: c.capabilityFallbacks,
      capabilities: { ...capabilities },
      estimatedUsage: t.estimatedUsage,
      cacheReadTokens: t.cacheReadTokens ?? 0,
    };
    if (previous)
      for (const name of CONTINUED) own[name] = addCounts(previous[name], own[name]);
    return { version: 1, ...own };
  }

  const writer = createDiagnosticsWriter({
    path: config.diagnosticsPath,
    generation: config.generation ?? null,
    snapshot,
    now,
  });
  ctx.onDone = () => writer.touch();

  return {
    ctx,
    snapshot,
    /**
     * Serves connections accepted elsewhere (the supervisor owns the listening socket
     * and hands each connection over IPC); `listenPort` is that socket's port, which
     * the Host check needs. Node starts its connection checks (headersTimeout,
     * requestTimeout) on 'listening'; without a bind that event is emitted here, or
     * handed-over connections that send nothing or trickle headers would never be reaped.
     */
    attach(listenPort) {
      port = listenPort;
      server.emit("listening");
    },
    accept(socket) {
      if (ctx.closing || port === null) return void socket.destroy();
      accepted.add(socket);
      socket.once("close", () => accepted.delete(socket));
      server.emit("connection", socket);
    },
    /**
     * Ends open client streams and upstream requests; resolves once all sockets closed,
     * the aborted handlers settled and the final diagnostics were written (later touches
     * are ignored). A server that never served (failed start) writes nothing, so the
     * previous adapter's snapshot survives.
     */
    close: async () => {
      await new Promise((resolve) => {
        ctx.closing = true;
        for (const stop of [...ctx.keepalives]) stop();
        for (const abort of [...ctx.requests]) abort("shutdown");
        server.close(() => resolve());
        server.closeAllConnections();
        for (const socket of accepted) socket.destroy();
        upstreamClient.close();
      });
      await Promise.allSettled([...pending]);
      if (port !== null) await writer.flush();
    },
  };
}
