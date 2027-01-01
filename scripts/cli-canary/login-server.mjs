// The temporary AgentPier of the login check: server/index.js of this checkout as a
// process of its own, with its own data, home folder, port and tmux socket, spoken to
// over HTTP as the browser does.
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { tmuxSocketPath } from "../../server/features/sessions/tmux-naming.js";
import { sweepRun } from "../test-process-sweep.mjs";

const execute = promisify(execFile);
const START_MS = 60_000;

async function freePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

/** An HTTP answer other than a success. */
export class RequestFailed extends Error {
  constructor(method, route, status, text) {
    super(`${method} ${route} answered ${status}: ${text}`);
    this.status = status;
  }
}

/**
 * Starts AgentPier with `env`; resolves `{ request, live, stop }`. A `body` that is a
 * Buffer is sent as it is. `live(route, onFrame)` opens a live stream and resolves the
 * function that closes it.
 */
export async function startServer({ env, checkout, log, signal }) {
  const port = await freePort();
  signal?.throwIfAborted();
  const child = spawn(process.execPath, [path.join(checkout, "server/index.js")], {
    cwd: checkout,
    env: { ...env, AGENTPIER_PORT: String(port) },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let gone = false;
  const exited = once(child, "exit").then(
    ([code]) => log(`The temporary AgentPier ended, exit ${code}\n`),
    (error) => log(`The temporary AgentPier could not be started: ${error.message}\n`),
  );
  exited.finally(() => (gone = true));
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (text) => log(`[agentpier] ${text}`));

  const origin = `http://127.0.0.1:${port}`;
  let cookie = "";
  async function request(method, route, body, { timeout = 30_000, stopping } = {}) {
    const limit = AbortSignal.timeout(timeout);
    const raw = Buffer.isBuffer(body);
    const type = raw ? "application/octet-stream" : "application/json";
    const response = await fetch(`${origin}${route}`, {
      method,
      signal: signal && !stopping ? AbortSignal.any([signal, limit]) : limit,
      headers: {
        origin,
        ...(cookie ? { cookie } : {}),
        ...(body === undefined ? {} : { "content-type": type }),
      },
      ...(body === undefined ? {} : { body: raw ? body : JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new RequestFailed(method, route, response.status, text);
    cookie ||= (response.headers.get("set-cookie") ?? "").split(";")[0];
    return text ? JSON.parse(text) : null;
  }

  async function live(route, onFrame) {
    const socket = new WebSocket(`${origin.replace("http", "ws")}${route}`, {
      headers: { origin, cookie },
      handshakeTimeout: 10_000,
    });
    socket.on("message", (data) => onFrame(JSON.parse(data)));
    await once(socket, "open");
    // It may also end with the server.
    socket.on("error", (error) => log(`Live stream: ${error.message}\n`));
    return () => socket.terminate();
  }

  async function stop() {
    for (const [name, patience] of [
      ["SIGTERM", 8000],
      ["SIGKILL", 2000],
    ]) {
      if (gone) break;
      try {
        process.kill(-child.pid, name);
      } catch {
        // Gone meanwhile, or never started.
      }
      await Promise.race([exited, delay(patience, null, { ref: false })]);
    }
  }

  try {
    const deadline = Date.now() + START_MS;
    for (;;) {
      signal?.throwIfAborted();
      if (gone || Date.now() > deadline)
        throw new Error("The temporary AgentPier did not start.");
      try {
        await request("GET", "/api/health", undefined, { timeout: 2000 });
        break;
      } catch {
        await delay(150);
      }
    }
    const password = randomBytes(24).toString("hex");
    await request("POST", "/auth/setup", { username: "login-check", password });
  } catch (error) {
    await stop();
    throw error;
  }
  return { request, live, stop };
}

/** The socket folders of the AgentPier on `data` in /tmp, named after hashed folders. */
function socketFolders(data) {
  const roots = [
    data,
    ...(fs.existsSync(data) ? fs.readdirSync(data) : []).map((name) =>
      path.join(data, name),
    ),
  ];
  const own = new Set(
    roots.map((root) => createHash("sha256").update(root).digest("hex").slice(0, 20)),
  );
  return fs
    .readdirSync("/tmp")
    .filter((name) => name.startsWith("agentpier-") && own.has(name.split("-").at(-1)))
    .map((name) => path.join("/tmp", name));
}

/**
 * Ends the processes that work inside `work`. On macOS the sweep sees only the
 * environment, and ps does not show the one of a running `npm install`: left over from a
 * killed run, it would write the folder again.
 */
async function endInside(work) {
  if (process.platform !== "darwin" || !fs.existsSync(work)) return;
  const folder = `${fs.realpathSync(work)}/`;
  // lsof exits 1 when it could not read one of them.
  const { stdout } = await execute("/usr/sbin/lsof", [
    ...["-a", "-d", "cwd", "-u", String(process.getuid()), "-Fpn"],
  ]).catch((error) => error);
  let pid;
  for (const line of (stdout ?? "").split("\n"))
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (`${line.slice(1)}/`.startsWith(folder) && pid !== process.pid)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone meanwhile.
      }
}

/**
 * Ends and removes what the run in the throwaway folder `work` left, whether or not its
 * AgentPier could still be asked: the tmux server on the socket of `data`, every
 * process that got a folder in `work`, the sockets and the folder itself. Only call it
 * while holding the lock, before the data folder is emptied.
 */
export async function cleanUp({ work, data, tmux }) {
  const socket = tmuxSocketPath(data);
  if (fs.existsSync(socket) && tmux)
    await execute(tmux, ["-S", socket, "kill-server"], { timeout: 5000 }).catch(() => {});
  if (work) {
    sweepRun([work], { graceMs: 4000 });
    await endInside(work);
  }
  for (const folder of [path.dirname(socket), ...socketFolders(data)])
    fs.rmSync(folder, { recursive: true, force: true });
  if (work)
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
