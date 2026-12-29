// Longer than the stop service's own 10 s, so a late answer still settles the stop.
const STOP_TIMEOUT_MS = 15000;
// OpenCode runs that subagent no longer: it ended by itself.
const GONE = "session not running";

/**
 * The OpenCode driver of TaskControl (task-control.js): a subagent is a child session,
 * and a stop is the `session.abort` command on the native request channel, which the
 * launch (requests/opencode-events.js) runs for a session below the one it follows
 * only. OpenCode's background shells are not listed. `commands` is NativeCommands
 * (native-commands.js).
 */
export function openCodeTaskDriver({ commands }) {
  return {
    connected: (session) => commands.connected(session.id),
    canStop: (session, task) => task.kind === "agent",
    async stop(session, task) {
      const result = await commands.send(
        session.id,
        { name: "session.abort", params: { sessionID: task.id } },
        { timeoutMs: STOP_TIMEOUT_MS },
      );
      return !result.ok && result.reason === GONE ? { ...result, gone: true } : result;
    },
  };
}
