// Longer than the stop service's own 10 s, so a late answer still settles the stop.
const STOP_TIMEOUT_MS = 15000;
// OpenCode runs that subagent no longer: it ended by itself.
const GONE = "session not running";

/**
 * The OpenCode driver of TaskControl (task-control.js): a subagent is a child session,
 * and a stop is the `session.abort` command on the native request channel, which the
 * launch (requests/opencode-events.js) runs for a session below the one it follows
 * only. OpenCode's background shells are not listed. `commands` is NativeCommands
 * (native-commands.js), `state` the turns the launch reports (CodexTaskState).
 */
export function openCodeTaskDriver({ commands, state }) {
  const abort = async (session, params) => {
    const result = await commands.send(
      session.id,
      { name: "session.abort", params },
      { timeoutMs: STOP_TIMEOUT_MS },
    );
    return !result.ok && result.reason === GONE ? { ...result, gone: true } : result;
  };
  return {
    // The followed session's own answer (answer-control.js). Its server goes on with
    // the messages that waited, each as its own message.
    answer: {
      turn: (session, conversation) =>
        conversation ? state.turn(session.id, conversation) : null,
      stop: ({ session, turn, conversation }) =>
        abort(session, { sessionID: conversation, turnId: turn }),
    },
    connected: (session) => commands.connected(session.id),
    canStop: (session, task) => task.kind === "agent",
    stop: (session, task) => abort(session, { sessionID: task.id }),
  };
}
