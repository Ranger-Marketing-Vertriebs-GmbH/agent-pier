// The GitHub broker: one loopback listener of the server through which sessions,
// agents and the server itself use GitHub connections whose tokens are in the key
// vault, proving who calls with an access token. Its state lives in
// <dataDir>/github-broker/: state.json (the port, kept across restarts so running
// sessions' git configuration stays valid), access.json (AccessTokens) and the CA
// (broker-ca.js). A saved port that cannot be had means a new one and one warning.
// `limits` are the git door's (gitDoorLimits). Sessions and agents also get a gh door:
// one Unix socket each (ghSocketLocation), opened by issue, closed by revoke and retain,
// and opened again by start for every holder access.json keeps; `ghLimits` bound each
// (ghDoorLimits). The listener's plain HTTP requests are the MCP door's (mcp-door.js),
// bounded by `mcpLimits` (mcpDoorLimits), except `/svc/…`, which go to the service door
// (service-door.js) set by useServiceDoor, and `/model/…`, which go to the model door
// (model-door.js) set by useModelDoor.
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { clearStaleSocket } from "../../lib/stale-socket.js";
import { privateFolder } from "../../lib/storage.js";
import { ghSocketLocation } from "../repositories/github-vault-launch.js";
import { loadBrokerCa } from "./broker-ca.js";
import { holderKind } from "./door-rules.js";
import { createGhDoor, ghDoorLimits } from "./gh-door.js";
import { createGitDoor } from "./git-door.js";
import { createMcpDoor, mcpDoorLimits } from "./mcp-door.js";
import { modelDoorMissing } from "./model-door.js";
import { serviceDoorMissing } from "./service-door.js";

/** The broker's state folder in a data directory. */
export const brokerDir = (dataDir) => path.join(dataDir, "github-broker");

// The holders that run gh: sessions and agents.
const ghHolder = (holder) => /^(session|agent):./.test(holder);

// The private folders of a gh socket: ~/.agentpier-gh and the data dir's folder below
// it, or the one /tmp folder.
function ghSocketFolders(socketPath) {
  const folder = path.dirname(socketPath);
  const parent = path.dirname(folder);
  return path.basename(parent) === ".agentpier-gh" ? [parent, folder] : [folder];
}

export class GithubBroker {
  #dataDir;
  #home;
  #dir;
  #routes;
  #forwarderSocket;
  #directRequest;
  #ghLimits;
  #accessTokens;
  #log;
  #ca;
  #door;
  #mcpLimits;
  #mcpDoor;
  #modelDoor = modelDoorMissing;
  #serviceDoor = serviceDoorMissing;
  #server = null;
  #sockets = new Set();
  #starting = null;
  #closed = false;
  // holder -> Promise<{ server, socketPath, connections }> of its gh socket.
  #ghSockets = new Map();
  // holder -> Promise of its gh socket closing; a new socket waits for it.
  #ghClosing = new Map();
  port = null;

  constructor({
    dataDir,
    routes,
    accessTokens,
    forwarderSocket,
    directRequest = https.request,
    log = console,
    limits,
    ghLimits,
    home = os.homedir(),
    mcpLimits,
  }) {
    this.#ghLimits = { ...ghDoorLimits, ...ghLimits };
    this.#dataDir = dataDir;
    this.#home = home;
    this.#routes = routes;
    this.#forwarderSocket = forwarderSocket;
    this.#directRequest = directRequest;
    this.#dir = brokerDir(dataDir);
    this.#accessTokens = accessTokens;
    this.#log = log;
    this.#ca = loadBrokerCa({ dir: this.#dir });
    this.#door = createGitDoor({
      routes,
      ca: this.#ca,
      forwarderSocket,
      directRequest,
      log,
      limits,
    });
    this.#mcpLimits = { ...mcpDoorLimits, ...mcpLimits };
    this.#mcpDoor = createMcpDoor({
      routes,
      forwarderSocket,
      log,
      maxConnections: this.#mcpLimits.maxConnections,
    });
  }

  get caFile() {
    return this.#ca.caFile;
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
      fs.writeFileSync(temporary, `${JSON.stringify({ version: 1, port })}\n`, {
        mode: 0o600,
      });
      fs.renameSync(temporary, this.#stateFile);
    } catch {
      this.#log?.warn?.("GitHub broker: its port could not be saved.");
    }
  }

  /**
   * Listens on 127.0.0.1 and on the gh sockets of kept holders (once; again after a
   * failure); `{ port }`. A closed broker does not start again.
   */
  start() {
    if (this.#closed)
      return Promise.reject(
        Object.assign(new Error("The GitHub broker is closed."), {
          code: "GITHUB_BROKER_CLOSED",
        }),
      );
    this.#starting ??= this.#listen()
      .then(async (started) => {
        await this.#openKeptGhSockets();
        return started;
      })
      .catch((error) => {
        this.#starting = null;
        throw error;
      });
    return this.#starting;
  }

  // A holder whose socket cannot be had keeps its token; its gh fails until a reissue.
  async #openKeptGhSockets() {
    const holders = this.#accessTokens.holders().filter(ghHolder);
    await Promise.all(
      holders.map((holder) =>
        this.#ghSocket(holder).catch((error) =>
          this.#log?.warn?.(
            `GitHub broker: the gh socket of a ${holderKind(holder)} could not be opened (${error?.code || "error"}).`,
          ),
        ),
      ),
    );
  }

  async #listen() {
    const { headMs, idleMs, keepAliveMs, maxListenerConnections } = this.#mcpLimits;
    const server = http.createServer(
      {
        headersTimeout: headMs,
        requestTimeout: 0,
        connectionsCheckingInterval: Math.min(1000, headMs),
      },
      // Node sets `server.timeout` again for each request on a kept-alive socket.
      (req, res) => {
        if (req.url?.startsWith("/svc/")) return this.#serviceDoor(req, res);
        if (req.url?.startsWith("/model/")) return this.#modelDoor(req, res);
        return this.#mcpDoor(req, res);
      },
    );
    server.timeout = idleMs;
    server.keepAliveTimeout = keepAliveMs;
    server.maxConnections = maxListenerConnections;
    server.on("connection", (socket) => {
      this.#sockets.add(socket);
      socket.once("close", () => this.#sockets.delete(socket));
    });
    server.on("connect", (req, socket, head) => this.#door.connect(req, socket, head));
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
      // A saved port that cannot be had, whatever the reason, means a new one.
      if (!saved) throw error;
      this.#log?.warn?.(
        `GitHub broker moved to a new port (${error?.code || "error"}); running sessions need a reload.`,
      );
      await listen(0);
    }
    // The broker serves the processes AgentPier runs; it never keeps a process alive.
    server.unref();
    this.#server = server;
    this.port = server.address().port;
    if (this.port !== saved) this.#persist(this.port);
    return { port: this.port };
  }

  /** Sends the listener's `/svc/` requests to `handler` (createServiceDoor). */
  useServiceDoor(handler) {
    this.#serviceDoor = handler;
  }

  /** Sends the listener's `/model/` requests to `handler` (createModelDoor). */
  useModelDoor(handler) {
    this.#modelDoor = handler;
  }

  /**
   * The holder's access token with `grants`, and for a session or an agent the path of
   * its gh socket, listening once this resolves (`socket` null for other holders).
   */
  async issue(holder, grants) {
    const token = this.#accessTokens.issue(holder, grants);
    if (!ghHolder(holder)) return { token, socket: null };
    const { socketPath } = await this.#ghSocket(holder);
    return { token, socket: socketPath };
  }

  /**
   * The access token of a holder without a gh socket (`mcp:`, `server:`, `model:`) with
   * `grants`, at once: the same token issue gives, persisted the same way. A session or
   * agent holder throws: it needs issue, which opens its gh socket.
   */
  issueToken(holder, grants) {
    if (!/^(mcp|server|model):/.test(String(holder)))
      throw Error("A session or agent holder needs issue for its gh socket.");
    return this.#accessTokens.issue(holder, grants);
  }

  /** The holder's access token, or null. */
  token(holder) {
    return this.#accessTokens.token(holder);
  }

  /** Where the gh socket of a session or agent holder with a token listens, or null. */
  socket(holder) {
    if (!ghHolder(holder) || !this.#accessTokens.token(holder)) return null;
    return ghSocketLocation(this.#dataDir, holder, { home: this.#home });
  }

  /** Drops the holder's access token and closes its gh socket. */
  async revoke(holder) {
    const gone = this.#accessTokens.revoke(holder);
    await this.#closeGh(holder);
    return gone;
  }

  /** Drops every holder `keep` rejects and closes their gh sockets; how many went. */
  async retain(keep) {
    const dropped = this.#accessTokens.retain(keep);
    const left = new Set(this.#accessTokens.holders());
    await Promise.all(
      [...this.#ghSockets.keys()]
        .filter((holder) => !left.has(holder))
        .map((holder) => this.#closeGh(holder)),
    );
    return dropped;
  }

  #ghSocket(holder) {
    let open = this.#ghSockets.get(holder);
    if (open) return open;
    open = this.#listenGh(holder);
    this.#ghSockets.set(holder, open);
    open.catch(() => {
      if (this.#ghSockets.get(holder) === open) this.#ghSockets.delete(holder);
    });
    return open;
  }

  async #listenGh(holder) {
    await this.#ghClosing.get(holder);
    const socketPath = ghSocketLocation(this.#dataDir, holder, { home: this.#home });
    for (const folder of ghSocketFolders(socketPath)) privateFolder(folder);
    // A socket file nobody listens on (a crash) is replaced; a live one is refused.
    await clearStaleSocket(socketPath);
    const { maxConnections, headMs, idleMs, keepAliveMs, direct } = this.#ghLimits;
    const server = http.createServer(
      {
        headersTimeout: headMs,
        requestTimeout: 0,
        connectionsCheckingInterval: Math.min(1000, headMs),
      },
      createGhDoor({
        holder,
        accessToken: () => this.#accessTokens.token(holder),
        routes: this.#routes,
        forwarderSocket: this.#forwarderSocket,
        directRequest: this.#directRequest,
        log: this.#log,
        limits: direct,
      }),
    );
    server.maxConnections = maxConnections;
    server.timeout = idleMs;
    server.keepAliveTimeout = keepAliveMs;
    const connections = new Set();
    server.on("connection", (socket) => {
      connections.add(socket);
      socket.once("close", () => connections.delete(socket));
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", () => {});
    server.unref();
    const open = { server, socketPath, connections };
    try {
      fs.chmodSync(socketPath, 0o600);
    } catch (error) {
      await this.#stopGh(open);
      throw error;
    }
    return open;
  }

  async #stopGh({ server, connections }) {
    const closed = new Promise((resolve) => server.close(() => resolve()));
    for (const socket of connections) socket.destroy();
    // Node removes the socket file when the server closes.
    await closed;
  }

  #closeGh(holder) {
    const open = this.#ghSockets.get(holder);
    if (!open) return this.#ghClosing.get(holder);
    this.#ghSockets.delete(holder);
    const closing = open
      .then(
        (entry) => this.#stopGh(entry),
        () => {},
      )
      .finally(() => {
        if (this.#ghClosing.get(holder) === closing) this.#ghClosing.delete(holder);
      });
    this.#ghClosing.set(holder, closing);
    return closing;
  }

  async close() {
    this.#closed = true;
    const starting = this.#starting;
    this.#starting = null;
    await starting?.catch(() => {});
    await Promise.all([...this.#ghSockets.keys()].map((holder) => this.#closeGh(holder)));
    const server = this.#server;
    this.#server = null;
    this.port = null;
    this.#door.close();
    if (!server) return;
    const closed = new Promise((resolve) => server.close(() => resolve()));
    for (const socket of this.#sockets) socket.destroy();
    await closed;
  }
}
