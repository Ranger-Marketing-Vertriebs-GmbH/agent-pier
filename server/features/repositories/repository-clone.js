// The server-side `git clone` of a repository profile: an environment that keeps no
// inherited Git override, and the run of git with timeout, shutdown and failure text.
import { spawn } from "node:child_process";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { gitMessageEnvironment } from "../../lib/git-locale.js";
import { safeGitArgs } from "../../lib/git-command.js";
import { problem } from "../../lib/storage.js";

export function cloneEnvironment(scratch) {
  const env = { ...process.env };
  // Preserve proxy and custom certificate support, but discard every inherited
  // Git override (config injection, helpers, tracing, executable paths, etc.).
  for (const key of Object.keys(env))
    if (key.startsWith("GIT_") && !["GIT_SSL_CAINFO", "GIT_SSL_CAPATH"].includes(key))
      delete env[key];
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  // runClone classifies failures by their English text.
  return gitMessageEnvironment({
    ...env,
    HOME: scratch,
    XDG_CONFIG_HOME: scratch,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/usr/bin/false",
    SSH_ASKPASS: "/usr/bin/false",
    GCM_INTERACTIVE: "Never",
    AGENTPIER_GIT_CREDENTIAL_FILE: path.join(scratch, "credential.json"),
  });
}
export function runClone(args, options, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted)
      return reject(problem(serverMessages.repositories.cloneShutdown, 503));
    let stderr = "";
    let timedOut = false;
    const child = spawn("git", safeGitArgs(args), {
      ...options,
      stdio: ["ignore", "ignore", "pipe"],
      detached: process.platform !== "win32",
    });
    const stop = () => {
      try {
        if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const release = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    };
    child.stderr.on("data", (chunk) => {
      if (stderr.length < 32768)
        stderr += chunk.toString().slice(0, 32768 - stderr.length);
    });
    child.once("error", () => {
      release();
      reject(problem(serverMessages.repositories.gitUnavailable));
    });
    child.once("close", (code) => {
      release();
      if (signal.aborted)
        return reject(problem(serverMessages.repositories.cloneShutdown, 503));
      if (timedOut) return reject(problem(serverMessages.repositories.cloneTimeout, 504));
      if (code === 0) return resolve();
      // Never surface raw Git output: servers can echo credentials in any error.
      let message = serverMessages.repositories.cloneFailed;
      if (
        /authentication failed|could not read Username|access denied|403|401/i.test(
          stderr,
        )
      )
        message = serverMessages.repositories.cloneAuthenticationFailed;
      else if (/certificate|SSL peer|SSL connect/i.test(stderr))
        message = serverMessages.repositories.cloneCertificateFailed;
      else if (/redirect/i.test(stderr))
        message = serverMessages.repositories.cloneRedirectUnsupported;
      reject(problem(message));
    });
  });
}
