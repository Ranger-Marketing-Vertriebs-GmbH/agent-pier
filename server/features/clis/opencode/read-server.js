// A private OpenCode server for one read of stored sessions, as each session has one of
// its own while it runs (requests/opencode-launch.js). `--stdio` prints the address and
// ties the server to this process: it ends when its standard input closes, so none
// outlives AgentPier.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readServerArgs } from "./definition.js";

const START_MS = 15000;
const STOP_MS = 2000;
const MAX_LINE = 4096;
const URL_SHAPE = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

/** The address in the server's first line of output. */
function address(child) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(Error("The OpenCode server did not start"));
    const timer = setTimeout(fail, START_MS);
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      // Read on all the same: a full pipe would block the server.
      if (output.includes("\n") || output.length > MAX_LINE) return;
      output += chunk;
      if (!output.includes("\n")) return;
      try {
        const { url } = JSON.parse(output.slice(0, output.indexOf("\n")));
        if (URL_SHAPE.test(url)) resolve(url);
        else fail();
      } catch {
        fail();
      }
    });
    child.once("close", () => {
      clearTimeout(timer);
      fail();
    });
  });
}

/**
 * Starts one with `env` (readEnvironment). `ready` resolves `{ url, password }` or rejects, `done`
 * resolves once the process is gone, `stop()` ends it and resolves with `done`.
 */
export function startReadServer(command, env) {
  const password = randomBytes(32).toString("hex");
  const { OPENCODE_SERVER_USERNAME: _name, ...own } = env;
  const child = spawn(command, readServerArgs, {
    // Not the session's folder, which may be gone and needs no server.
    cwd: env.XDG_CONFIG_HOME,
    env: { ...own, OPENCODE_SERVER_PASSWORD: password },
    stdio: ["pipe", "pipe", "ignore"],
  });
  // `close` follows; a program that cannot run has no process to end.
  child.once("error", () => {});
  child.stdin.on("error", () => {});
  const done = new Promise((resolve) => child.once("close", resolve));
  const ready = address(child).then((url) => ({ url, password }));
  // Not every caller waits for it before it stops.
  ready.catch(() => {});
  let timer;
  return {
    ready,
    done,
    stop() {
      child.stdin.end();
      timer ??= setTimeout(() => child.kill("SIGKILL"), STOP_MS);
      return done.then(() => clearTimeout(timer));
    },
  };
}
