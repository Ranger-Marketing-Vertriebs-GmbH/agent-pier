import { spawn } from "node:child_process";

const KILL_DELAY = 1000;
const EXIT_GRACE = 500;
const OUTPUT_LIMIT = 32768;

/**
 * Runs a CLI's status command and resolves with `{ stdout, stderr, exitCode }`. It has
 * its own process group: the timeout, an abort or too much output end that with SIGTERM
 * and a second later with SIGKILL, launchers and their children alike. The promise
 * settles once the CLI is gone, so a caller waits `timeout` and about a second at most.
 */
export function runStatusCommand(command, args, { env, cwd, signal, timeout }) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    const output = { stdout: "", stderr: "" };
    let failure = null,
      killTimer,
      exitTimer;
    const kill = (name) => {
      try {
        process.kill(-child.pid, name);
      } catch {}
    };
    // A process that left the group may still hold the pipes: they are not waited for.
    const end = () => {
      kill("SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
    };
    // SIGTERM first: the CLI may be storing a refreshed login.
    const stop = (error) => {
      if (failure) return;
      failure = error;
      kill("SIGTERM");
      killTimer = setTimeout(end, KILL_DELAY);
    };
    const abort = () => stop(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(
      () => stop(new Error("The CLI took too long to report its status")),
      timeout,
    );
    const finish = () => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(exitTimer);
      signal.removeEventListener("abort", abort);
    };
    for (const name of ["stdout", "stderr"]) {
      child[name].setEncoding("utf8");
      child[name].on("data", (chunk) => {
        output[name] += chunk;
        if (output[name].length > OUTPUT_LIMIT)
          stop(new Error("The CLI printed too much for a status answer"));
      });
    }
    child.on("error", (error) => {
      finish();
      reject(error);
    });
    // A background child may keep the pipes open: the answer is complete without it.
    child.on("exit", () => {
      clearTimeout(timer);
      exitTimer = setTimeout(end, EXIT_GRACE);
    });
    child.on("close", (exitCode) => {
      finish();
      kill("SIGKILL");
      if (failure) reject(failure);
      else resolve({ ...output, exitCode });
    });
  });
}
