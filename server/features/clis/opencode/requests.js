import { fileURLToPath } from "node:url";

export const shellToolName = "bash";
export const startupDialogs = {};
/** Without the wrapper OpenCode would start its per-user background service. */
export const wrapsEveryLaunch = true;

/**
 * Starts OpenCode through opencode-launch.js, which runs the session's private server
 * and the terminal UI. Returns the replacement launch; `grants` receives what the
 * wrapper must be able to run (see codex/requests.js).
 */
export async function prepareRequests({ file, env, grants }, launch) {
  const wrapper = fileURLToPath(
    new URL("../../requests/opencode-launch.js", import.meta.url),
  );
  grants.push(
    { access: "read", path: launch.command },
    { access: "read", path: process.execPath },
    { access: "read", path: wrapper },
  );
  return { ...launch, command: process.execPath, args: [wrapper, file], env };
}
