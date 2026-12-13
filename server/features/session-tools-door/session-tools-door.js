// The session tools door: one loopback listener of the server through which a coding
// CLI reaches AgentPier's session tool servers by URL instead of a stdio relay process
// (agentbus-mcp.js, memory-mcp.js, session-stdio.js). It only forwards: each route
// goes to the private Unix socket whose handler, credentials, limits and audit already
// serve the relays, with the bearer the relay would send.
//   POST /agentbus/mcp -> the AgentBus broker socket
//   POST /memory/mcp   -> the memory broker socket
//   POST /session/mcp  -> the session MCP socket (session-integration.js)
// It speaks TLS with its own self-signed certificate (door-certificate.js), which each
// CLI gets as the one file it trusts for the door: a program that took the port while
// AgentPier restarted cannot present it, and the CLI sends it no bearer.
// Its port is kept in <dataDir>/session-tools-door/state.json across restarts, because
// running sessions hold the URL; a saved port that cannot be had means a new one and one
// warning (those sessions need a reload).
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { SESSION_TOOLS_CA_VARIABLE } from "../../lib/clean-environment.js";
import { privateFolder } from "../../lib/storage.js";
import { addGrant } from "../nono/sandbox-grants.js";
import { doorCertificate } from "./door-certificate.js";

/** The door's state folder in a data directory. */
export const doorDir = (dataDir) => path.join(dataDir, "session-tools-door");

/**
 * Per route: the most a request body may hold (what its socket accepts) and how long
 * the socket may take to answer. AgentBus answers within 30 s (agentbus/wait 25 s),
 * memory within 10 s, and the session socket holds agent_ask for about 110 s under the
 * CLIs' tool timeout of 150 s (session-launch.js).
 */
export const doorRoutes = Object.freeze({
  agentbus: { maxBody: 65536, timeoutMs: 35000 },
  memory: { maxBody: 65536, timeoutMs: 15000 },
  session: { maxBody: 131072, timeoutMs: 155000 },
});

/**
 * Connections at once, and how long receiving a request's head and body may take.
 * One door serves the three routes of every session, while each socket behind it
 * allows 64 connections of its own and agent_ask holds one for about 110 s: the cap is
 * theirs together (3 x 64), so the door never refuses what a socket would take.
 */
export const doorLimits = Object.freeze({
  maxConnections: 192,
  headMs: 10000,
  requestMs: 15000,
  keepAliveMs: 5000,
});

const loopback = new Set(["127.0.0.1", "::ffff:127.0.0.1"]);
const bearerPattern = /^Bearer [A-Za-z0-9._~-]{1,256}$/;
const routePattern = /^\/(agentbus|memory|session)\/mcp$/;

function refuse(req, res, status, error, headers = {}) {
  res.writeHead(status, {
    ...headers,
    "content-type": "application/json",
    "cache-control": "no-store",
    connection: "close",
  });
  res.end(JSON.stringify({ error }));
  req.resume();
}

/**
 * Refuses a body over its route's cap with 413. What the client still sends is read
 * and dropped, so the client gets to read the answer before the socket closes; the
 * socket is destroyed once the answer went out and the body ended, or a second
 * later for a body that does not end.
 */
function tooLarge(req, res) {
  refuse(req, res, 413, "body_too_large");
  const { socket } = req;
  res.once("finish", () => {
    const timer = setTimeout(() => socket.destroy(), 1000);
    timer.unref();
    socket.once("close", () => clearTimeout(timer));
    if (req.complete) socket.destroySoon();
    else req.once("end", () => socket.destroySoon());
  });
}

/**
 * The request body, or null once it passed `max` bytes; the rest is left to the
 * caller (tooLarge). Rejects when the client goes away.
 */
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const done = (value) => {
      req.off("data", data).off("end", end).off("error", abort).off("close", gone);
      resolve(value);
    };
    const data = (chunk) => {
      size += chunk.length;
      if (size > max) done(null);
      else chunks.push(chunk);
    };
    const end = () => done(Buffer.concat(chunks));
    const abort = (error) => {
      req.off("data", data).off("end", end).off("close", gone);
      reject(error);
    };
    const gone = () => req.complete || abort(Error("client_gone"));
    req.on("data", data).once("end", end).once("error", abort).once("close", gone);
  });
}

export class SessionToolsDoor {
  #dir;
  #sockets;
  #log;
  #limits;
  #routes;
  #server = null;
  #connections = new Set();
  #starting = null;
  #closed = false;
  port = null;
  /** The certificate file a CLI trusts for the door, while it listens. */
  certFile = null;

  /**
   * `sockets` maps each route (agentbus, memory, session) to a function returning the
   * path of its Unix socket.
   */
  constructor({ dataDir, sockets, log = console, limits, routes }) {
    this.#dir = doorDir(dataDir);
    this.#sockets = sockets;
    this.#log = log;
    this.#limits = { ...doorLimits, ...limits };
    this.#routes = { ...doorRoutes, ...routes };
  }

  /** The URL of `route` while the door listens, else null. */
  url(route) {
    return this.port && this.#routes[route]
      ? `https://127.0.0.1:${this.port}/${route}/mcp`
      : null;
  }

  /**
   * The URL of `route` for a launch with environment `env` of the CLI whose driver is
   * `cli` (`extraCaVariable`, the variable the door's certificate goes into, and
   * `ownCaVariables`, those that name a CA of the operator's), or null: then the launch
   * keeps its stdio relay. That is so while the door does not listen, and when `env`
   * already names another file in one of those variables (a company proxy's CA): the
   * door does not replace it, and the CLI must keep trusting it.
   */
  reach(route, cli, env = {}) {
    const url = this.url(route);
    const variable = cli?.extraCaVariable;
    if (!url || !variable) return null;
    const own = [variable, ...(cli.ownCaVariables || [])];
    const foreign = own.some((name) => {
      const named = env[name];
      return named !== undefined && named !== "" && named !== this.certFile;
    });
    return foreign ? null : url;
  }

  /**
   * `launch` with what reaching the door needs once `reach` gave a URL: the CLI's
   * extra-CA variable naming the certificate file (and SESSION_TOOLS_CA_VARIABLE
   * saying that this file is the door's), the door's port open in a sandbox that
   * blocks the network, and a read grant on that file.
   */
  admit(launch, cli) {
    return addGrant(
      {
        ...launch,
        env: {
          ...launch.env,
          [cli.extraCaVariable]: this.certFile,
          [SESSION_TOOLS_CA_VARIABLE]: this.certFile,
        },
        openPorts: [...new Set([...(launch.openPorts || []), this.port])],
      },
      { access: "read", path: this.certFile },
    );
  }

  get #stateFile() {
    return path.join(this.#dir, "state.json");
  }

  #savedPort() {
    try {
      const { port } = JSON.parse(fs.readFileSync(this.#stateFile, "utf8"));
      return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
    } catch {
      return null;
    }
  }

  #persist(port) {
    const temporary = `${this.#stateFile}.${process.pid}.tmp`;
    try {
      privateFolder(this.#dir);
      fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, port })}\n`, {
        mode: 0o600,
      });
      fs.renameSync(temporary, this.#stateFile);
    } catch {
      this.#log?.warn?.("Session tools door: its port could not be saved.");
    }
  }

  /** Listens on 127.0.0.1 (once; again after a failure); `{ port }`. */
  start() {
    if (this.#closed)
      return Promise.reject(
        Object.assign(new Error("The session tools door is closed."), {
          code: "SESSION_TOOLS_DOOR_CLOSED",
        }),
      );
    this.#starting ??= this.#listen().catch((error) => {
      this.#starting = null;
      throw error;
    });
    return this.#starting;
  }

  async #listen() {
    const { headMs, requestMs, keepAliveMs, maxConnections } = this.#limits;
    const tls = doorCertificate(this.#dir);
    if (tls.replaced)
      this.#log?.warn?.(
        "Session tools door has a new certificate; running sessions need a reload for their AgentPier tools.",
      );
    const server = https.createServer(
      {
        key: tls.key,
        cert: tls.cert,
        handshakeTimeout: headMs,
        headersTimeout: headMs,
        // Bounds receiving a request only; a call may then wait for its answer.
        requestTimeout: requestMs,
        connectionsCheckingInterval: Math.min(1000, headMs),
      },
      (req, res) => this.#handle(req, res),
    );
    // No idle timeout during a call: each forward has its own (doorRoutes).
    server.timeout = 0;
    server.keepAliveTimeout = keepAliveMs;
    server.maxConnections = maxConnections;
    server.on("connection", (socket) => {
      this.#connections.add(socket);
      socket.once("close", () => this.#connections.delete(socket));
    });
    const listen = (port) =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
    const saved = this.#savedPort();
    try {
      await listen(saved ?? 0);
    } catch (error) {
      if (!saved) throw error;
      this.#log?.warn?.(
        `Session tools door moved to a new port (${error?.code || "error"}); running sessions need a reload for their AgentPier tools.`,
      );
      await listen(0);
    }
    server.on("error", () => {});
    // The door serves the CLIs AgentPier runs; it never keeps the process alive.
    server.unref();
    this.#server = server;
    this.certFile = tls.certFile;
    this.port = server.address().port;
    if (this.port !== saved) this.#persist(this.port);
    return { port: this.port };
  }

  async #handle(req, res) {
    // Bound to 127.0.0.1; checked again so no other listener setup can widen it.
    if (!loopback.has(req.socket.remoteAddress))
      return refuse(req, res, 403, "loopback_only");
    // A rebound DNS name or a proxy names another host; a browser sends Origin.
    if (req.headers.host !== `127.0.0.1:${this.port}`)
      return refuse(req, res, 403, "host_not_allowed");
    if (req.headers.origin !== undefined) return refuse(req, res, 403, "origin_refused");
    const route = routePattern.exec(req.url || "")?.[1];
    if (!route) return refuse(req, res, 404, "not_found");
    if (req.method !== "POST")
      return refuse(req, res, 405, "method_not_allowed", { allow: "POST" });
    const authorization = req.headers.authorization;
    if (typeof authorization !== "string" || !bearerPattern.test(authorization))
      return refuse(req, res, 401, "invalid_token");
    const type = String(req.headers["content-type"] || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (type !== "application/json") return refuse(req, res, 415, "json_required");
    const { maxBody, timeoutMs } = this.#routes[route];
    const declared = Number(req.headers["content-length"]);
    if (declared > maxBody) return tooLarge(req, res);
    let body;
    try {
      body = await readBody(req, maxBody);
    } catch {
      return res.destroy();
    }
    if (!body) return tooLarge(req, res);
    this.#forward(req, res, { route, body, timeoutMs, authorization });
  }

  #forward(req, res, { route, body, timeoutMs, authorization }) {
    const headers = {
      authorization,
      "content-type": "application/json",
      "content-length": body.length,
      // Keeps the socket from closing while Node flushes a large write.
      connection: "keep-alive",
    };
    for (const name of ["accept", "mcp-protocol-version"]) {
      const value = req.headers[name];
      if (typeof value === "string" && value.length <= 200) headers[name] = value;
    }
    let socketPath;
    try {
      socketPath = this.#sockets[route]();
    } catch {
      socketPath = null;
    }
    if (!socketPath) return refuse(req, res, 503, "unavailable");
    const upstream = http.request(
      { socketPath, path: "/mcp", method: "POST", agent: false, headers },
      (response) => {
        // A notification's 204 from the local brokers is the 202 streamable HTTP
        // clients expect; the session socket answers 202 itself.
        const status = response.statusCode === 204 ? 202 : response.statusCode;
        const type = response.headers["content-type"];
        res.writeHead(status, {
          "cache-control": "no-store",
          ...(type && status !== 202 ? { "content-type": type } : {}),
        });
        response.once("error", () => res.destroy());
        response.pipe(res);
      },
    );
    const deadline = setTimeout(() => {
      upstream.destroy();
      if (!res.headersSent) refuse(req, res, 504, "timeout");
      else res.destroy();
    }, timeoutMs);
    upstream.once("close", () => clearTimeout(deadline));
    upstream.once("error", () => {
      clearTimeout(deadline);
      if (!res.headersSent) refuse(req, res, 502, "unavailable");
      else res.destroy();
    });
    // The client gave up (an interrupt, its own timeout): the socket's handler sees
    // its request close and ends its wait, as with a relay's cancelled call.
    res.once("close", () => {
      if (!res.writableFinished) upstream.destroy();
    });
    upstream.end(body);
  }

  async close() {
    this.#closed = true;
    const starting = this.#starting;
    this.#starting = null;
    await starting?.catch(() => {});
    const server = this.#server;
    this.#server = null;
    this.port = null;
    this.certFile = null;
    if (!server) return;
    const closed = new Promise((resolve) => server.close(() => resolve()));
    for (const socket of this.#connections) socket.destroy();
    await closed;
  }
}
