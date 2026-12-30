import path from "node:path";
import { privateDirectory } from "../../../lib/storage.js";
import { unpackEnvironment } from "../../../lib/unpack-folder.js";

const FOLDERS = {
  XDG_CONFIG_HOME: "config",
  XDG_DATA_HOME: "data",
  XDG_STATE_HOME: "state",
  XDG_CACHE_HOME: "cache",
};

/** Environment that keeps one account's OpenCode state under `root`. */
export function profileEnv(root) {
  const env = {};
  for (const [name, folder] of Object.entries(FOLDERS))
    env[name] = privateDirectory(path.join(root, folder));
  return env;
}

export function configRoot(env, home) {
  return path.join(
    env.XDG_CONFIG_HOME || path.join(env.HOME || home, ".config"),
    "opencode",
  );
}

export function dataRoot(env, home) {
  return path.join(
    env.XDG_DATA_HOME || path.join(env.HOME || home, ".local", "share"),
    "opencode",
  );
}

/**
 * Reads `auth list --format json`: one entry per integration with its connections.
 * A connection of an environment variable is not a sign-in of this account.
 */
export function parseAuthStatus(stdout, _stderr, exitCode) {
  if (exitCode !== 0) return "unknown";
  let integrations;
  try {
    integrations = JSON.parse(stdout);
  } catch {
    return "unknown";
  }
  if (!Array.isArray(integrations)) return "unknown";
  const stored = integrations.some((item) =>
    item?.connections?.some((connection) => connection?.type !== "env"),
  );
  return stored ? "authenticated" : "unauthenticated";
}

// Every run of an account outside a sandbox unpacks into AgentPier's own folder; a
// sandboxed session brings its own (sandbox.js).
export { unpackEnvironment as hostEnvironment };
