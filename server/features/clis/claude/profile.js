import path from "node:path";
import { unpackEnvironment } from "../../../lib/unpack-folder.js";
import { accountFolder } from "../account-folder.js";

/** Environment that keeps one account's Claude Code state under `root`. */
export function profileEnv(root, owner) {
  const dir = accountFolder(root, "claude", owner);
  return { CLAUDE_CONFIG_DIR: dir, CLAUDE_SECURESTORAGE_CONFIG_DIR: dir };
}

export function configRoot(env, home) {
  return env.CLAUDE_CONFIG_DIR || path.join(env.HOME || home, ".claude");
}

export const dataRoot = configRoot;

export function parseAuthStatus(stdout) {
  const status = JSON.parse(stdout);
  if (status.loggedIn === true) return "authenticated";
  if (status.loggedIn === false) return "unauthenticated";
  return "unknown";
}

// As for OpenCode: outside a sandbox its libraries are unpacked into AgentPier's own
// folder, in one into the session's (sandbox.js).
export { unpackEnvironment as hostEnvironment };
