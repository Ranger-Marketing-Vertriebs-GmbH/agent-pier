// The GitHub broker: one loopback listener of the server through which sessions,
// agents and the server itself use GitHub connections whose tokens are in the key
// vault, proving who calls with an access token. Its state lives in
// <dataDir>/github-broker/: state.json (the port, kept across restarts so running
// sessions' git configuration stays valid), access.json (AccessTokens) and the CA
// (broker-ca.js). A saved port that cannot be had means a new one and one warning.
// `limits` are the git door's (gitDoorLimits).
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { loadBrokerCa } from "./broker-ca.js";
import { createGitDoor } from "./git-door.js";

/** The broker's state folder in a data directory. */
export const brokerDir = (dataDir) => path.join(dataDir, "github-broker");

export class GithubBroker {
  #dir;
  #accessTokens;
  #log;
  #ca;
  #door;
  #server = null;
  #sockets = new Set();
  #starting = null;
  port = null;

  constructor({
    dataDir,
    routes,
    accessTokens,
    forwarderSocket,
    directRequest = https.request,
    log = console,
    limits,
  }) {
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

  /** Listens on 127.0.0.1 (once); answers `{ port }`. */
  start() {
    this.#starting ??= this.#listen().catch((error) => {
      this.#starting = null;
      throw error;
    });
    return this.#starting;
  }

  async #listen() {
    const server = http.createServer((_req, res) => {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found.\n");
    });
    server.headersTimeout = 30_000;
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

  /** The holder's access token with `grants` (`socket`: the gh door, later). */
  issue(holder, grants) {
    return { token: this.#accessTokens.issue(holder, grants), socket: null };
  }

  revoke(holder) {
    return this.#accessTokens.revoke(holder);
  }

  retain(keep) {
    return this.#accessTokens.retain(keep);
  }

  async close() {
    const starting = this.#starting;
    this.#starting = null;
    await starting?.catch(() => {});
    const server = this.#server;
    this.#server = null;
    this.port = null;
    if (!server) return;
    const closed = new Promise((resolve) => server.close(() => resolve()));
    for (const socket of this.#sockets) socket.destroy();
    await closed;
  }
}
