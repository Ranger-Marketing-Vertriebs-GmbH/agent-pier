import { fileURLToPath } from "node:url";
import { writeAgentShell } from "./agent-shell.js";
import definition from "./definition.js";
import { setToolPolicy } from "./session-config.js";

export const shellToolName = "shell";
export const startupDialogs = {};
/** Without the wrapper OpenCode would start its per-user background service. */
export const wrapsEveryLaunch = true;

/**
 * Starts OpenCode through opencode-launch.js, which runs the session's private server
 * and the terminal UI, with a shell of its own for the agent (agent-shell.js). Without
 * `--auto` every tool call asks. Returns the replacement launch; `grants` receives what
 * the wrapper must be able to run (see codex/requests.js).
 */
export async function prepareRequests({ file, folder, args, env, grants }, launch) {
  setToolPolicy(
    { env },
    {
      shell: writeAgentShell(folder, env),
      ask: !definition.unattendedArgs.some((arg) => args.includes(arg)),
    },
  );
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
