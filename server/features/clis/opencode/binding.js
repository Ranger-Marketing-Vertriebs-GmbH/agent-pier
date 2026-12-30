// How the native session binding knows an OpenCode session: AgentPier names it at
// launch (`--session`, which creates it) and runs its server (server-state.js).
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

/**
 * The process a receipt names: AgentPier's launch wrapper, a Node script in the pane.
 * The server looks for it above a claim from inside a sandbox (native-session-runtime.js).
 */
export const runtime = () => ({
  command: fileURLToPath(new URL("../../requests/opencode-launch.js", import.meta.url)),
  runtimeInterpreter: process.execPath,
});

/** A missing session id in a hook payload is an error. */
export const idOptional = false;

/** The OpenCode session id of a new AgentPier session `id`, in OpenCode's own format. */
export const pinnedId = (id) =>
  `ses_${createHash("sha256").update(id).digest("hex").slice(0, 26)}`;

/** OpenCode needs no hooks: the launch record keeps the session id its argv names. */
export function addHooks({ args }) {
  const at = args.indexOf("--session");
  return at >= 0 ? { providerSessionId: args[at + 1] } : {};
}

/**
 * The session the launch was started with, or the one the user opened in the terminal
 * UI since (its receipt, from requests/opencode-launch.js), and while its server runs that server's
 * `pid` (`starting` until it answers). `forInput` asks for a live one only. Null
 * without a pinned id (a pipeline turn, or a session still running from before
 * OpenCode 2, whose receipt decides).
 */
export function resolve(ctx, session, { forInput, launch, receipt }) {
  if (!launch?.providerSessionId) return null;
  const running = session.status === "running";
  const server = running ? ctx.serverState(session.id) : null;
  if (forInput && !server) return null;
  return {
    id: receipt?.providerSessionId ?? launch.providerSessionId,
    updatedAt: receipt?.updatedAt ?? launch.createdAt,
    ...(server && { pid: server.pid }),
    ...(running && !server && { starting: true }),
  };
}
