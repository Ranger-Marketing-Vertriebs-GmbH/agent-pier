/**
 * Remembers the launch mode the owner chose in the launch dialog for the CLI of the
 * session it started (POST /sessions and a ticket start), as the dialog itself does
 * (launch-modes.js): a mod's session start uses it (mod-host-api.js). Restricted
 * users, agents, pipelines, Autopilot, sequences and mods never get here. Advisory:
 * a failed write is logged and never fails the launch that already happened.
 */
export function rememberOwnerLaunchMode(services, req, session, launchMode) {
  if (req.principal?.role === "user" || typeof launchMode !== "string") return;
  if (!session?.tool) return;
  try {
    services.preferences?.rememberLaunchMode(session.tool, launchMode);
  } catch (error) {
    console.error(
      `AgentPier could not remember the launch mode: ${error?.code || "unknown error"}`,
    );
  }
}
