// What the tmux pane of an OpenCode session runs: a private `opencode serve` of its
// own on loopback, and the terminal UI attached to it. Both end together.
import fs from "node:fs";
import net from "node:net";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { isMainModule } from "../../lib/is-main-module.js";
import { closeConnection } from "../../lib/socket-errors.js";
import { stopOwnedGroup } from "../pipelines/native-owned-group.js";
import { recordNativeActivity } from "../sessions/native-session-activity.js";
import {
  claimNativeSession,
  recordNativeSession,
} from "../sessions/native-session-receipt.js";
import { NativeRequestChannel } from "./native-channel.js";
import { followOpenCode } from "./opencode-events.js";
import { openCodeClient } from "../clis/opencode/server-client.js";
import { titledConfig } from "../clis/opencode/tui.js";
import definition from "../clis/opencode/definition.js";

const KEEPER = fileURLToPath(new URL("./opencode-owned-backend.js", import.meta.url));
const SERVER_WAIT_MS = 20000;
// A plugin that never finishes loading must not keep the terminal UI from the user.
const PLUGIN_WAIT_MS = 10000;
const TERMINAL_GRACE_MS = 1000;
const ATTEMPTS = 3;
const PORT_TAKEN = /EADDRINUSE|address already in use|is port \d+ in use/i;
const OUTPUT_LIMIT = 64 * 1024;
const TAIL_LINES = 20;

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
 * Waits until the server has loaded the folder's plugins, for `waitMs` at most; it lists
 * none before. OpenCode's own models come first then, and the user's plugins load before
 * the configured providers: whoever asks for models in between sees OpenCode's only. The
 * terminal UI would show the first of them, and keep it after a switch of the agent.
 */
async function pluginsLoaded(client, { signal, waitMs }) {
  const deadline = Date.now() + waitMs;
  while (!signal.aborted && Date.now() < deadline) {
    try {
      const timeoutMs = Math.max(1, Math.min(2000, deadline - Date.now()));
      const { data } = await client.get("/api/plugin", { signal, timeoutMs });
      if (!Array.isArray(data) || data.length) return;
    } catch ({ status }) {
      // An answer that is an error will not become a list.
      if (status) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * Creates the session the launch names, in the server's folder; one that exists stays
 * as it is. The terminal UI would create it with its first prompt only, too late for
 * whoever asks the server about it. A refusal is named and left to the terminal UI.
 */
async function createSession(client, id, signal) {
  if (!id) return;
  try {
    await client.post("/api/session", { id }, { signal });
  } catch ({ status, tag }) {
    if (signal.aborted) return;
    const reason = [status ?? "no answer", tag].filter(Boolean).join(" ");
    process.stderr.write(`OpenCode did not create the session (${reason}).\n`);
  }
}

/**
 * Starts `opencode serve` in a process group of its own; `onGone` runs when it stopped
 * or could not run. `output()` is what it printed until `forget()`: it can contain
 * private tool arguments, so it is only shown when the server does not start.
 */
function startServer(launch, { env, port, onGone }) {
  const child = spawn(process.execPath, [KEEPER], {
    cwd: launch.cwd,
    env,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    detached: process.platform !== "win32",
  });
  let output = "",
    keep = true;
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      if (keep) output = (output + chunk).slice(-OUTPUT_LIMIT);
    });
  }
  // Not `close`: a process the server left behind may hold its output open.
  const ended = new Promise((resolve) => {
    child.once("exit", resolve);
    child.once("error", resolve);
  });
  ended.then(onGone);
  const closed = new Promise((resolve) => child.once("close", resolve));
  child.on("message", (message) => {
    if (message.type === "backend-exit") onGone();
  });
  child.send(
    {
      command: launch.command,
      args: ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
      cwd: launch.cwd,
    },
    () => {},
  );
  return {
    output: () => output,
    forget() {
      keep = false;
      output = "";
    },
    stop: () => stopOwnedGroup(child),
    /** Resolves once the group has ended and its output, if it closes, is read. */
    async ended() {
      await ended;
      let timer;
      const cap = new Promise((resolve) => (timer = setTimeout(resolve, 500)));
      await Promise.race([closed, cap]);
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
    },
  };
}

/**
 * Tells AgentPier where the server answers (`state`) and what it says about the session
 * `sessionId` until `close()` (opencode-events.js). A launch without a binding keeps the terminal
 * reading and its session. Null when AgentPier cannot be told: the terminal UI runs
 * all the same.
 */
function reportSession({ client, state, sessionId, cwd, args, env, terminalPid }) {
  const bound = Boolean(env.AGENTPIER_NATIVE_BINDING_FILE);
  let channel;
  try {
    channel = new NativeRequestChannel({ env, commands: true });
  } catch {
    process.stderr.write("This session cannot report its activity to AgentPier.\n");
    return null;
  }
  channel.server(state);
  const stop = followOpenCode({
    client,
    channel,
    sessionId,
    // As the server names it.
    directory: fs.realpathSync(cwd),
    unattended: definition.unattendedArgs.some((arg) => args.includes(arg)),
    onActivity: (update) => {
      if (bound) recordNativeActivity(update, env);
    },
    // The receipt overrides the session the launch record names (opencode/binding.js).
    onSession: (id) => bound && recordSession(id, env, terminalPid()),
  });
  return {
    close() {
      stop();
      channel.close();
    },
  };
}

/**
 * Writes the receipt that binds AgentPier's session to the conversation `id`. A
 * sandbox may deny reading the process list: the server then writes it, told the
 * terminal UI's process `pid`, which runs below this wrapper.
 */
async function recordSession(id, env, pid) {
  const data = { session_id: id };
  try {
    recordNativeSession(data, env, { pid: process.pid });
    return true;
  } catch (error) {
    if (!error.processUnreadable || !pid) return false;
    return claimNativeSession(data, env, { pid });
  }
}

/** The last lines of a server's output, without control sequences and its password. */
function outputTail(output, password) {
  const basic = Buffer.from(`opencode:${password}`).toString("base64");
  const lines = stripVTControlCharacters(output)
    .replaceAll(password, "[password]")
    .replaceAll(basic, "[password]")
    .split(/\r?\n/);
  // A cut-off first line may hold a part of the password.
  if (output.length >= OUTPUT_LIMIT) lines.shift();
  return lines
    .filter((line) => line.trim())
    .slice(-TAIL_LINES)
    .map((line) => `${line}\n`)
    .join("");
}

/**
 * Runs the launch in the request file `file` and resolves its exit code: the terminal
 * UI's own, non-zero when the server stopped first, 127 when it did not start within
 * `waitMs`. Its plugins get `pluginMs` more. While the terminal UI runs, AgentPier knows
 * the server (clis/opencode/server-state.js).
 */
export async function runOpenCodeLaunch(
  file,
  { env = process.env, waitMs = SERVER_WAIT_MS, pluginMs = PLUGIN_WAIT_MS } = {},
) {
  const launch = JSON.parse(fs.readFileSync(file, "utf8"));
  if (
    !launch.token ||
    launch.token !== env.AGENTPIER_REQUEST_TOKEN ||
    !launch.command ||
    !Array.isArray(launch.args)
  )
    throw Error("Invalid OpenCode launch");
  const at = launch.args.indexOf("--session");
  const sessionId = at < 0 ? null : launch.args[at + 1];

  let server,
    reports,
    terminal,
    escalation,
    starting = new AbortController(),
    ending = false,
    serverStopped = false;
  // A terminal UI that ignores the signal is killed, as the server's group is.
  const endTerminal = (signal) => {
    if (!terminal) return;
    terminal.kill(signal);
    escalation ??= setTimeout(() => terminal.kill("SIGKILL"), TERMINAL_GRACE_MS);
  };
  const stop = (signal) => {
    if (ending) return;
    ending = true;
    starting.abort();
    endTerminal(signal);
    server?.stop();
  };
  // Interactive cancellation goes to the terminal UI; the server has its own group.
  const ignore = () => {};
  process.on("SIGINT", ignore);
  process.on("SIGQUIT", ignore);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);

  /** One attempt on a new port with a new password; `info` is null when it failed. */
  const attempt = async (deadline, port) => {
    const url = `http://127.0.0.1:${port || (await freePort())}`;
    const password = randomBytes(32).toString("hex");
    // Server and terminal UI read the password here, never from argv.
    const serverEnv = { ...env, OPENCODE_SERVER_PASSWORD: password };
    delete serverEnv.OPENCODE_SERVER_USERNAME;
    const client = openCodeClient({ url, password });
    const result = { url, password, client, env: serverEnv, info: null };
    if (ending) return result;
    const signals = (starting = new AbortController());
    serverStopped = false;
    server = startServer(launch, {
      env: serverEnv,
      port: new URL(url).port,
      onGone() {
        if (ending || signals !== starting) return;
        serverStopped = true;
        signals.abort();
        endTerminal("SIGTERM");
      },
    });
    const info = await serverInfo(client, {
      signal: signals.signal,
      waitMs: deadline - Date.now(),
    });
    if (info) await createSession(client, sessionId, signals.signal);
    if (info) await pluginsLoaded(client, { signal: signals.signal, waitMs: pluginMs });
    if (info && !serverStopped) {
      result.info = info;
      server.forget();
    } else {
      server.stop();
      await server.ended();
    }
    return result;
  };

  try {
    const deadline = Date.now() + waitMs;
    let started;
    // A sandbox opened one port (clis/opencode/sandbox.js). One taken for a moment is
    // tried again; only the last try takes another, which a blocked network denies.
    const opened = Number(env.AGENTPIER_OPENCODE_PORT) || 0;
    for (let left = ATTEMPTS; left > 0; left--) {
      started = await attempt(deadline, left > 1 ? opened : 0);
      // Another process can take the port before the server listens on it.
      if (ending || started.info || !PORT_TAKEN.test(server.output())) break;
    }
    if (ending) return 1;
    const { url, client, password } = started;
    if (!started.info) {
      process.stderr.write(outputTail(server.output(), password));
      process.stderr.write("The OpenCode server did not start.\n");
      return 127;
    }
    const state = { url, password, pid: started.info.pid };
    if (sessionId)
      reports = reportSession({
        ...launch,
        client,
        state,
        sessionId,
        env,
        terminalPid: () => terminal?.pid,
      });
    terminal = spawn(launch.command, ["--server", url, ...launch.args], {
      cwd: launch.cwd,
      env: {
        ...started.env,
        OPENCODE_CLI_CONFIG_CONTENT: titledConfig(env.OPENCODE_CLI_CONFIG_CONTENT),
      },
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
    clearTimeout(escalation);
    reports?.close();
    server?.stop();
    await server?.ended();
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
