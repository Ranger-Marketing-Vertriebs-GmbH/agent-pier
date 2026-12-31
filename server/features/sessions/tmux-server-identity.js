import { legacyTmux } from "./styled-screen.js";

// Errors that mean the whole tmux server is gone, not one session or pane.
// A client that reaches a server while it shuts down reports "server exited unexpectedly".
const SERVER_GONE =
  /no server running|failed to connect|error connecting|no such file|server exited unexpectedly/i;

export function tmuxServerGone(message) {
  return SERVER_GONE.test(String(message || ""));
}

/**
 * pid alone is reused after a reboot; the start time makes the identity unique. The same
 * answer names the server's release, which decides the form of its screens
 * (styled-screen.js): AgentPier asks at its own start and after each session it starts,
 * the only time a new server can come up, so no screen read needs a process for it.
 */
export async function readTmuxServer(manager) {
  let output;
  try {
    output = await manager.tmux([
      "list-sessions",
      "-F",
      "#{pid}|#{start_time}|#{version}",
    ]);
  } catch (error) {
    if (tmuxServerGone(error.message)) return null;
    throw error;
  }
  const [pid, startTime, version] = String(output).split("\n")[0].trim().split("|");
  if (version) manager.legacyTmux = legacyTmux(version);
  return /^\d+$/.test(pid) && /^\d+$/.test(startTime)
    ? { pid: Number(pid), startTime: Number(startTime) }
    : null;
}

export function sameTmuxServer(a, b) {
  return !!a && !!b && a.pid === b.pid && a.startTime === b.startTime;
}
