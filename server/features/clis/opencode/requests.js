import { fileURLToPath } from "node:url";
import { writeAgentShell } from "./agent-shell.js";
import { selectShell } from "./session-config.js";

export { defaultOpenCodeTool as defaultAllowed } from "../../requests/cli-approval-defaults.js";
export const shellToolName = "shell";
/** Approvals remembered with OpenCode 1 still name it. */
export const formerShellToolName = "bash";
export const startupDialogs = {};
/** Without the wrapper OpenCode would start its per-user background service. */
export const wrapsEveryLaunch = true;

/** A shell of its own for the agent (agent-shell.js), in the launch's `folder`. */
export function prepareHeadless({ folder, env }, launch) {
  selectShell({ env }, writeAgentShell(folder, env, launch.keyVariable));
}

/**
 * Starts OpenCode through opencode-launch.js, which runs the session's private server
 * and the terminal UI, with a shell of its own for the agent (agent-shell.js). Returns
 * the replacement launch; `grants` receives what the wrapper must be able to run (see
 * codex/requests.js).
 */
export async function prepareRequests({ file, folder, env, grants }, launch) {
  prepareHeadless({ folder, env }, launch);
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
