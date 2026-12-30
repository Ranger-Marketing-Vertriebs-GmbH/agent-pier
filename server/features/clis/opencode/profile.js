import path from "node:path";
import { privateFolder } from "../../../lib/storage.js";
import { unpackEnvironment } from "../../../lib/unpack-folder.js";
import { accountFolder } from "../account-folder.js";

const FOLDERS = {
  XDG_CONFIG_HOME: "config",
  XDG_DATA_HOME: "data",
  XDG_STATE_HOME: "state",
  XDG_CACHE_HOME: "cache",
};

/** Environment that keeps one account's OpenCode state under `root`. */
export function profileEnv(root, owner) {
  const env = {};
  for (const [name, folder] of Object.entries(FOLDERS))
    env[name] = accountFolder(root, folder, owner);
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

/**
 * `env` for a read AgentPier makes by itself, outside a sandbox (sign-in state, session
 * list, export). OpenCode runs the plugins and MCP commands of the account's
 * configuration and of the folder it is started in even then, and a sandboxed session may
 * write both. Neither says anything about stored sessions, so such a run gets an empty
 * configuration no session is granted. Stored credentials: `storedCredential`.
 */
export function readEnvironment(env, dataDir) {
  const { OPENCODE_CONFIG: _file, OPENCODE_CONFIG_DIR: _folder, ...rest } = env;
  return {
    ...rest,
    XDG_CONFIG_HOME: privateFolder(path.join(dataDir, "opencode-no-config")),
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  };
}

// Every run of an account outside a sandbox unpacks into AgentPier's own folder; a
// sandboxed session brings its own (sandbox.js).
export { unpackEnvironment as hostEnvironment };
