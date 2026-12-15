// What AgentPier tells the mods' server hooks about sessions and runs
// (`session.turnFinished`, `run.finished`). Core code never imports the mods: it
// reaches the hook service through the services bag, read late, because the service
// is set after the observers exist. A hook never throws into, nor waits for, the caller.

/** The mods' view of the turns and runs `OperationsEvents` observes. */
export class ModEvents {
  /**
   * `host`: the services bag; `transition(key, value)`: the observer's persisted marks
   * (`turn:<id>` stays apart from the notifications' own `activity:<id>`);
   * `onError(error)`: where a failure of one of these steps is reported.
   */
  constructor({ host, transition, onError }) {
    Object.assign(this, { host, transition, onError });
  }
  /** The hook service of the mods, read late: it is set after this object exists. */
  service() {
    return this.host.hooks;
  }
  /** Whether a mod listens for finished turns (tracked even without a push device). */
  wanted() {
    try {
      return !!this.service()?.has?.("session.turnFinished");
    } catch (error) {
      this.onError(error);
      return false;
    }
  }
  /** Announce an event to the mods; the hook service never throws, nor waits. */
  announce(point, payload, target) {
    try {
      this.service()?.emit(point, payload, target);
    } catch (error) {
      this.onError(error);
    }
  }
  /** A pushed turn start is remembered at once, so a short turn is still seen. */
  turnStarted(sessionId) {
    if (this.wanted()) this.transition(`turn:${sessionId}`, "working");
  }
  /**
   * The mods' view of a session's turns, in its own persisted mark (`turn:<id>`) so
   * the notifications' mark never depends on a mod. A finished turn is announced to
   * the mods once, with or without a device (the hook service decides who may see it).
   */
  trackTurn(session, state) {
    const turn = this.transition(`turn:${session.id}`, state);
    if (!(turn.changed && turn.previous === "working" && state === "idle")) return;
    this.announce(
      "session.turnFinished",
      {
        session: {
          id: session.id,
          cli: session.tool,
          projectId: this.projectOf(session.id),
          name: session.name ?? null,
        },
      },
      { sessionId: session.id },
    );
  }
  /** An ended pipeline run (not a gate), to the mods of its project. */
  runFinished(run) {
    this.announce(
      "run.finished",
      {
        run: {
          id: run.id,
          projectId: run.projectId ?? null,
          pipelineName: run.pipelineName ?? null,
          status: run.status,
        },
      },
      run.projectId ? { projectId: run.projectId } : {},
    );
  }
  /** The project a session's tools are granted for, null without one. */
  projectOf(sessionId) {
    // Mirrors modSessionProjectId (server/features/mods/mod-host-api.js), which core
    // must not import.
    try {
      return this.host.sessionMcp?.grantFor?.(sessionId)?.projectIds?.[0] ?? null;
    } catch (error) {
      this.onError(error);
      return null;
    }
  }
}
