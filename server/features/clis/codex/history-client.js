import { spawn } from "node:child_process";
import { serverMessages } from "../../../lib/i18n/de.js";
import { problem } from "../../../lib/storage.js";
import { MAX_HISTORY } from "../../chat/history-files.js";

// The app-server runs the sign-in command of the configured model provider as it starts,
// and a sandboxed session may write the account's configuration. Reading history asks
// no provider, so it names the built-in one, whose sign-in the file cannot replace.
const BUILT_IN_PROVIDER = ["-c", 'model_provider="openai"'];

const KILL_DELAY = 1500;
const CLOSE_GRACE = 500;

// In groups of their own, the app-servers get no signal meant for AgentPier: those still
// running when it exits are killed. Should it be killed itself, their stdin ends.
const running = new Set();
let exitHook = false;
function track(client) {
  running.add(client);
  if (exitHook) return;
  exitHook = true;
  process.once("exit", () => {
    for (const { child } of running) killGroup(child, "SIGKILL");
  });
}

/** Signals a launcher and everything it started alike. */
function killGroup(child, name) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, name);
  } catch {
    // The group is gone.
  }
}

/** Read-only JSON-RPC client. Never resumes a thread, submits a turn or answers approvals. */
export class CodexHistoryClient {
  constructor(command, env, cwd, configArgs = []) {
    this.pending = new Map();
    this.sequence = 0;
    this.buffer = "";
    const args = [...configArgs, ...BUILT_IN_PROVIDER];
    this.child = spawn(command, [...args, "app-server", "--listen", "stdio://"], {
      env,
      cwd,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    track(this);
    this.gone = new Promise((resolve) => this.child.once("close", resolve));
    this.child.stderr.resume();
    this.child.stdout.setEncoding("utf8");
    this.child.stdin.on("error", () => {});
    this.child.stdout.on("data", (chunk) => {
      this.buffer += chunk.toString("utf8");
      if (this.buffer.length > MAX_HISTORY) {
        this.close();
        return;
      }
      let newline;
      while ((newline = this.buffer.indexOf("\n")) >= 0) {
        const line = this.buffer.slice(0, newline);
        this.buffer = this.buffer.slice(newline + 1);
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const entry = this.pending.get(message.id);
        if (!entry || message.method) continue;
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error)
          entry.reject(problem(serverMessages.chat.codexVersionUnsupported, 409));
        else entry.resolve(message.result);
      }
    });
    const failed = () => {
      this.closed = true;
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(problem(serverMessages.chat.codexHistoryUnavailable, 503));
      }
      this.pending.clear();
      // A launcher may leave the process behind that it started.
      this.close();
    };
    this.child.on("error", failed);
    this.child.on("exit", failed);
    this.ready = this.rpc("initialize", {
      clientInfo: {
        name: "agentpier_history",
        title: "AgentPier history",
        version: "1.0.0",
      },
      capabilities: { experimentalApi: true },
    }).then(() =>
      this.child.stdin.write(
        JSON.stringify({ method: "initialized", params: {} }) + "\n",
      ),
    );
    this.ready.catch(() => {});
  }
  rpc(method, params) {
    if (
      ![
        "initialize",
        "thread/list",
        "thread/read",
        "thread/turns/list",
        "thread/items/list",
        "model/list",
        "account/rateLimits/read",
      ].includes(method)
    )
      throw problem(serverMessages.chat.readOnlyHistoryRequired);
    return new Promise((resolve, reject) => {
      if (this.closed)
        return reject(problem(serverMessages.chat.codexHistoryUnavailable, 503));
      const id = ++this.sequence;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(problem(serverMessages.chat.codexReadTimeout, 504));
        this.close();
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }
  async request(method, params) {
    await this.ready;
    return this.rpc(method, params);
  }
  /**
   * Ends the process group with SIGTERM and 1.5 s later with SIGKILL. Settles once it is
   * gone, after 2 s at most.
   */
  close() {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(problem(serverMessages.chat.codexDisconnected, 503));
    }
    this.pending.clear();
    this.closing = this.end();
    return this.closing;
  }
  async end() {
    let timer;
    const late = new Promise((resolve) => {
      timer = setTimeout(() => {
        killGroup(this.child, "SIGKILL");
        // A process that left the group may still hold the pipes: they are not waited for.
        for (const pipe of [this.child.stdin, this.child.stdout, this.child.stderr])
          pipe.destroy();
        timer = setTimeout(resolve, CLOSE_GRACE);
      }, KILL_DELAY);
    });
    killGroup(this.child, "SIGTERM");
    await Promise.race([this.gone, late]);
    clearTimeout(timer);
    // What closed its pipes but did not end.
    killGroup(this.child, "SIGKILL");
    running.delete(this);
  }
}
