// What the tmux pane of an OpenCode session runs: a private `opencode serve` of its
// own on loopback, and the terminal UI attached to it. Both end together.
import fs from "node:fs";
import net from "node:net";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../lib/is-main-module.js";
import { closeConnection } from "../../lib/socket-errors.js";
import { stopOwnedGroup } from "../pipelines/native-owned-group.js";
import { openCodeClient } from "../clis/opencode/server-client.js";
import { serverStateFile, writeServerState } from "../clis/opencode/server-state.js";

const SERVER_WAIT_MS = 20000;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer(closeConnection);
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** What `/api/info` answers once the server is up; null after `waitMs` or an abort. */
async function serverInfo(client, { signal, waitMs }) {
  const deadline = Date.now() + waitMs;
  while (!signal.aborted && Date.now() < deadline) {
    try {
      const timeoutMs = Math.max(1, Math.min(2000, deadline - Date.now()));
      return (await client.get("/api/info", { signal, timeoutMs })).data;
    } catch {
      // Not listening yet.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return null;
}

/**
 * Creates the session the launch names, in the server's folder; one that exists stays
 * as it is. The terminal UI would create it with its first prompt only, too late for
 * whoever asks the server about it.
 */
async function createSession(client, args, signal) {
  const at = args.indexOf("--session");
  if (at < 0) return;
  // A server that refuses it leaves the explanation to the terminal UI.
  await client.post("/api/session", { id: args[at + 1] }, { signal }).catch(() => {});
}

/**
 * Runs the launch in the request file `file` and resolves its exit code: the terminal
 * UI's own, non-zero when the server stopped first, 127 when it did not start within
 * `waitMs`. While the terminal UI runs, `<id>.opencode-server.json` beside `file`
 * names the server (clis/opencode/server-state.js).
 */
export async function runOpenCodeLaunch(
  file,
  { env = process.env, waitMs = SERVER_WAIT_MS } = {},
) {
  const launch = JSON.parse(fs.readFileSync(file, "utf8"));
  if (
    !launch.token ||
    launch.token !== env.AGENTPIER_REQUEST_TOKEN ||
    !launch.command ||
    !Array.isArray(launch.args)
  )
    throw Error("Invalid OpenCode launch");
  const stateFile = serverStateFile(file);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const password = randomBytes(32).toString("hex");
  // Server and terminal UI read the password here, never from argv.
  const serverEnv = { ...env, OPENCODE_SERVER_PASSWORD: password };
  delete serverEnv.OPENCODE_SERVER_USERNAME;

  let terminal,
    ending = false,
    serverStopped = false;
  const starting = new AbortController();
  const stop = (signal) => {
    if (ending) return;
    ending = true;
    starting.abort();
    terminal?.kill(signal);
  };
  // Interactive cancellation goes to the terminal UI; the server has its own group.
  const ignore = () => {};
  process.on("SIGINT", ignore);
  process.on("SIGQUIT", ignore);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);

  const keeper = fileURLToPath(new URL("./opencode-owned-backend.js", import.meta.url));
  const backend = spawn(process.execPath, [keeper], {
    cwd: launch.cwd,
    env: serverEnv,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    detached: process.platform !== "win32",
  });
  const serverGone = () => {
    if (ending) return;
    serverStopped = true;
    starting.abort();
    terminal?.kill("SIGTERM");
  };
  const backendClosed = new Promise((resolve) => {
    for (const event of ["close", "error"])
      backend.once(event, () => {
        serverGone();
        resolve();
      });
  });
  backend.on("message", (message) => {
    if (message.type === "backend-exit") serverGone();
  });
  backend.send(
    {
      command: launch.command,
      args: ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
      cwd: launch.cwd,
    },
    () => {},
  );

  try {
    const client = openCodeClient({ url, password });
    const info = await serverInfo(client, { signal: starting.signal, waitMs });
    if (info) await createSession(client, launch.args, starting.signal);
    if (ending) return 1;
    if (!info || serverStopped) {
      process.stderr.write("The OpenCode server did not start.\n");
      return 127;
    }
    writeServerState(stateFile, { url, password, pid: info.pid });
    terminal = spawn(launch.command, ["--server", url, ...launch.args], {
      cwd: launch.cwd,
      env: serverEnv,
      stdio: "inherit",
    });
    const code = await new Promise((resolve) => {
      terminal.once("error", () => resolve(127));
      terminal.once("close", (code) => resolve(code ?? 1));
    });
    if (serverStopped)
      process.stderr.write("The OpenCode server stopped unexpectedly.\n");
    return serverStopped && code === 0 ? 1 : code;
  } finally {
    ending = true;
    fs.rmSync(stateFile, { force: true });
    stopOwnedGroup(backend);
    await backendClosed;
    process.removeListener("SIGINT", ignore);
    process.removeListener("SIGQUIT", ignore);
    process.removeListener("SIGTERM", stop);
    process.removeListener("SIGHUP", stop);
  }
}
if (isMainModule(import.meta.url)) {
  try {
    process.exitCode = await runOpenCodeLaunch(process.argv[2]);
  } catch {
    process.stderr.write("Unable to start OpenCode.\n");
    process.exitCode = 127;
  }
}
