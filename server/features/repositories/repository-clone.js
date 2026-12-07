// The server-side `git clone` of a repository profile: an environment that keeps no
// inherited Git override, the GitHub broker's git door for a connection whose token is
// in the key vault, and the run of git with timeout, shutdown and failure text.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { gitMessageEnvironment } from "../../lib/git-locale.js";
import { safeGitArgs } from "../../lib/git-command.js";
import { problem } from "../../lib/storage.js";
import { vaultGitConfig } from "./github-vault-launch.js";

// Settings of the environment that would take a clone through the git door past the
// broker: a CA file or folder (git prefers it to http.sslCAInfo) and the hosts that
// skip a proxy.
const DOOR_BYPASS = ["GIT_SSL_CAINFO", "GIT_SSL_CAPATH", "NO_PROXY", "no_proxy"];

/**
 * The git door for the server's clone of a connection whose token is in the key vault:
 * an access token of a holder of its own per clone (`server:<credentialId>:<uuid>`; a
 * second issue for one holder shares its token, and the first clone's cleanup would
 * revoke it under the second), granted that connection's host, and the `key=value`
 * settings that send the connection's git hosts through the broker with its CA
 * (vaultGitConfig, the one builder of that configuration).
 * The settings hold the access token: they go to git through its environment
 * (cloneEnvironment), never its argument list, and git keeps them out of the clone's
 * config. `cleanup` revokes the holder.
 */
export async function vaultCloneSetup(broker, credential) {
  // The token is in the vault; only the broker that would use it is not running.
  if (!broker?.port)
    throw problem(serverMessages.repositories.vaultGithubUnavailable, 503);
  const holder = `server:${credential.id}:${randomUUID()}`;
  const { token } = await broker.issue(holder, {
    hosts: { [new URL(credential.host).hostname]: credential.id },
    sandboxed: false,
  });
  const configs = vaultGitConfig([new URL(credential.host).hostname], {
    port: broker.port,
    token,
    caFile: broker.caFile,
  }).map(([key, value]) => `${key}=${value}`);
  return { configs, cleanup: () => broker.revoke(holder) };
}

/** The clone's environment; `configs` (`key=value`) reach git as GIT_CONFIG_*. */
export function cloneEnvironment(scratch, configs = []) {
  const env = { ...process.env };
  // Preserve proxy and custom certificate support, but discard every inherited
  // Git override (config injection, helpers, tracing, executable paths, etc.).
  for (const key of Object.keys(env))
    if (key.startsWith("GIT_") && !["GIT_SSL_CAINFO", "GIT_SSL_CAPATH"].includes(key))
      delete env[key];
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  if (configs.length) for (const key of DOOR_BYPASS) delete env[key];
  configs.forEach((config, index) => {
    const split = config.indexOf("=");
    env[`GIT_CONFIG_KEY_${index}`] = config.slice(0, split);
    env[`GIT_CONFIG_VALUE_${index}`] = config.slice(split + 1);
  });
  if (configs.length) env.GIT_CONFIG_COUNT = String(configs.length);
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
      // Through the git door (no helper) a refused token ends in git's prompt for one.
      const refused =
        /authentication failed|could not read (Username|Password)|unable to get password|access denied|403|401/i;
      if (refused.test(stderr))
        message = serverMessages.repositories.cloneAuthenticationFailed;
      else if (/certificate|SSL peer|SSL connect/i.test(stderr))
        message = serverMessages.repositories.cloneCertificateFailed;
      else if (/redirect/i.test(stderr))
        message = serverMessages.repositories.cloneRedirectUnsupported;
      reject(problem(message));
    });
  });
}
