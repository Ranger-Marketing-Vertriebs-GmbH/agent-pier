import express from "express";
import { rateLimit } from "express-rate-limit";
import { problem } from "../lib/storage.js";
import { machineHostBranch } from "./hook-endpoint.js";
import { sourceKey, viaFunnel } from "./tailscale-request.js";
import { tokenHash } from "../features/device-bridges/bridge-pairing.js";
import { BRIDGE_BUNDLE } from "../features/device-bridges/bridge-files.js";

// The machine paths of device bridges on AgentPier's own port, mounted before
// `authorizeRequest` (which refuses every Authorization header): `POST /bridge/claim`,
// `POST /bridge/unpair`, the downloads (`GET /bridge/install.sh`, `/bridge/launcher.mjs`
// and `/bridge/agentpier-device-bridge.mjs`) and the token check `GET /bridge/connect`
// here, the `/bridge/connect` WebSocket in bridge-websocket.js. They follow the rule
// of the MCP endpoint and agent hooks: the local machine, any tailnet device through
// Tailscale Serve (tagged ones too, which carry no login) or a configured network
// host; never Funnel, never a token in the query, and never a browser, except for
// the downloads, which hold no secret. Error bodies are machine codes and are not
// localized.
export const bridgePaths = /^\/bridge(?:\/|$)/;
const maxBody = 4096;

/** A refusal of the bridge transport, with its machine code. */
const forbidden = (message) =>
  Object.assign(problem(message, 403), { code: "DEVICE_BRIDGE_FORBIDDEN" });

/**
 * The host branch a bridge request arrived on: `local`, `tailscale` or `network`
 * (machineHostBranch; the dev server's own host counts as local). Funnel, query
 * tokens and, unless `browsers` is set (the install files of a later part), browser
 * requests are refused with 403.
 */
export function authorizeBridgeTransport(req, config, { browsers = false } = {}) {
  const headers = req.headers;
  if (viaFunnel(headers)) throw forbidden("Bridges are not reachable through Funnel.");
  if (
    !browsers &&
    (headers.origin !== undefined || headers["sec-fetch-site"] !== undefined)
  )
    throw forbidden("Bridges do not accept browser requests.");
  if (new URL(req.url || "/", "http://bridge").searchParams.has("token"))
    throw forbidden("Bridge tokens are accepted only in the Authorization header.");
  const localHosts = (config.devOrigins || []).map((origin) => new URL(origin).host);
  const branch = machineHostBranch(req, config, { localHosts });
  if (!branch) throw forbidden("Bridges require the local, Tailscale or network host.");
  return branch;
}

/**
 * The AgentPier address a bridge reaches on `branch`: the loopback port, the
 * Tailscale Serve origin, or the network host the request named.
 */
export function bridgeOrigin(branch, req, config) {
  if (branch === "tailscale") return new URL(config.remoteUrl).origin;
  if (branch === "network") return `http://${req.headers.host}`;
  return `http://127.0.0.1:${config.port}`;
}

/** The Bearer token of a request, or null. */
export function bearer(req) {
  const value = req.headers.authorization;
  return typeof value === "string" && /^Bearer [A-Za-z0-9_-]{16,128}$/.test(value)
    ? value.slice(7)
    : null;
}

// What a bridge downloads, by path: the file's content type and its text for the
// origin it was fetched from (bridge-files.js). The bundle also carries its hash.
const downloads = {
  "/bridge/install.sh": {
    type: "text/x-shellscript; charset=utf-8",
    text: (files, origin) => files.installScript(origin),
  },
  "/bridge/launcher.mjs": {
    type: "text/javascript; charset=utf-8",
    text: (files) => files.launcher(),
  },
  // The Node pin for the bridge's own Node (bridge-node.js), for `update`.
  "/bridge/node.json": {
    type: "application/json; charset=utf-8",
    text: (files) => files.nodeManifest(),
  },
  [`/bridge/${BRIDGE_BUNDLE}`]: {
    type: "text/javascript; charset=utf-8",
    text: (files, origin) => files.bundle(origin),
  },
};
const posts = new Set(["/bridge/claim", "/bridge/unpair"]);

const record = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value) ? value : null;

/**
 * The middleware for every `/bridge` path but the WebSocket upgrade; any other path
 * there answers 404. `services.deviceBridges` (device-bridge-wiring.js) claims,
 * unpairs and holds the files (`files`, bridge-files.js). In front: the transport
 * check and at most `requestLimit` requests a minute per source; behind it, the
 * pairing's own failure limits.
 *
 * - The downloads answer `Cache-Control: no-cache`, the bundle with its hash in
 *   `X-AgentPier-Bridge-Hash`, or `503 DEVICE_BRIDGE_NOT_BUILT` before a build.
 *   They carry no secret, so they answer a browser too (on purpose: the owner may
 *   open the script to read it); they send no CORS headers, and Funnel is still
 *   refused.
 * - `GET /bridge/connect` without an upgrade tells a client why its WebSocket was
 *   refused, which Node's WebSocket does not report: `401` for an unknown token,
 *   `426` for a known one.
 */
export function bridgeEndpoint(
  services,
  effective,
  { requestLimit = 60, bodyTimeoutMs = 15000 } = {},
) {
  const router = express.Router();
  const reply = (res, status, body, headers = {}) => {
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    if (body === null) res.status(status).end();
    else res.status(status).json(body);
  };
  const ours = (req) => bridgePaths.test(req.path);
  router.use((req, res, next) => {
    if (!ours(req)) return next();
    const fetched = Object.hasOwn(downloads, req.path) || req.path === "/bridge/connect";
    if (!fetched && !posts.has(req.path))
      return reply(res, 404, { error: "DEVICE_BRIDGE_PATH_UNKNOWN" });
    const allowed = fetched ? ["GET", "HEAD"] : ["POST"];
    if (!allowed.includes(req.method))
      return reply(
        res,
        405,
        { error: "DEVICE_BRIDGE_METHOD_NOT_ALLOWED" },
        { Allow: allowed.join(", ") },
      );
    try {
      req.bridgeBranch = authorizeBridgeTransport(req, effective(), {
        browsers: Object.hasOwn(downloads, req.path),
      });
    } catch {
      return reply(res, 403, { error: "DEVICE_BRIDGE_FORBIDDEN" });
    }
    // The whole body must arrive in time, as for hooks.
    req.setTimeout(bodyTimeoutMs, () => req.destroy());
    next();
  });
  router.use(
    rateLimit({
      windowMs: 60_000,
      limit: requestLimit,
      skip: (req) => !ours(req),
      keyGenerator: (req) => sourceKey(req, req.bridgeBranch),
      standardHeaders: "draft-8",
      legacyHeaders: false,
      handler: (_req, res) =>
        res.status(429).json({ error: "DEVICE_BRIDGE_RATE_LIMITED" }),
    }),
  );
  router.get("/bridge/connect", (req, res) => {
    const token = bearer(req);
    const known = token && services.deviceBridges.store.byTokenHash(tokenHash(token));
    if (!known) return reply(res, 401, { error: "DEVICE_BRIDGE_UNAUTHORIZED" });
    reply(
      res,
      426,
      { error: "DEVICE_BRIDGE_UPGRADE_REQUIRED" },
      { Upgrade: "websocket" },
    );
  });
  for (const [route, download] of Object.entries(downloads))
    router.get(route, (req, res) => {
      const origin = bridgeOrigin(req.bridgeBranch, req, effective());
      let text;
      try {
        text = download.text(services.deviceBridges.files, origin);
      } catch (error) {
        console.error(`Device bridge download failed: ${error?.code || "unknown error"}`);
        return reply(res, 503, { error: "DEVICE_BRIDGE_UNAVAILABLE" });
      }
      if (text === null) return reply(res, 503, { error: "DEVICE_BRIDGE_NOT_BUILT" });
      const bundle = typeof text === "object";
      res.setHeader("Content-Type", download.type);
      res.setHeader("Cache-Control", "no-cache");
      if (bundle) res.setHeader("X-AgentPier-Bridge-Hash", text.hash);
      res.status(200).send(bundle ? text.text : text);
    });
  const json = express.json({ limit: maxBody, strict: true });
  router.post("/bridge/claim", json, (req, res) => {
    const body = record(req.body);
    if (!body || !req.is("application/json"))
      return reply(res, 400, { error: "DEVICE_BRIDGE_INVALID_BODY" });
    const config = effective();
    try {
      const { token, bridgeId } = services.deviceBridges.claim({
        code: body.code,
        name: body.name,
        replaces: body.replaces,
        source: sourceKey(req, req.bridgeBranch),
        origin: bridgeOrigin(req.bridgeBranch, req, config),
      });
      reply(res, 200, { token, bridgeId });
    } catch (error) {
      if (error?.code === "DEVICE_BRIDGE_RATE_LIMITED")
        return reply(
          res,
          429,
          { error: error.code },
          { "Retry-After": String(Math.ceil(error.retryAfterMs / 1000)) },
        );
      if (/^DEVICE_BRIDGE_[A-Z_]+$/.test(error?.code || "") && error.status === 400)
        return reply(res, 400, { error: error.code });
      console.error(`Device bridge claim failed: ${error?.code || "unknown error"}`);
      reply(res, 503, { error: "DEVICE_BRIDGE_UNAVAILABLE" });
    }
  });
  router.post("/bridge/unpair", async (req, res) => {
    const token = bearer(req);
    const bridges = services.deviceBridges;
    const bridge = token ? bridges.store.byTokenHash(tokenHash(token)) : null;
    if (!bridge) return reply(res, 401, { error: "DEVICE_BRIDGE_UNAUTHORIZED" });
    try {
      await bridges.unpair(bridge.id, { by: "bridge" });
    } catch (error) {
      console.error(`Device bridge unpair failed: ${error?.code || "unknown error"}`);
      return reply(res, 503, { error: "DEVICE_BRIDGE_UNAVAILABLE" });
    }
    reply(res, 204, null);
  });
  // A body over the cap or that is no JSON.
  router.use((error, req, res, next) => {
    if (!ours(req)) return next(error);
    reply(res, error?.status === 413 ? 413 : 400, {
      error:
        error?.status === 413 ? "DEVICE_BRIDGE_TOO_LARGE" : "DEVICE_BRIDGE_INVALID_BODY",
    });
  });
  return router;
}
