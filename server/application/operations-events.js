import { createHash, randomUUID } from "node:crypto";
import { readStamp } from "../lib/read-stamp.js";
import { AgentApprovalEvents } from "./agent-approval-events.js";
import { replyPreview, requestNotice, runNotice, sessionNotice } from "./push-notices.js";

// The audited action of each status that ends a pipeline run.
const pipelineEnded = {
  completed: "pipeline.completed",
  failed: "pipeline.failed",
  cancelled: "pipeline.cancelled",
};

// Pushed events that start a model turn, whatever the poll reads afterwards.
const turnStarts = new Set(["UserPromptSubmit", "turn/started"]);

// How long a request of a session an agent controls waits for the agent before it
// notifies the owner anyway.
export const agentRequestHoldMs = 15 * 60 * 1000;

/** Observe durable metadata and native activity without attaching a terminal client. */
export class OperationsEvents {
  constructor(options) {
    // The services, read late: agents' coding sessions learn who answered a prompt.
    this.host = options;
    this.init(options);
    // Agents' approvals and team proposals, for the agent-approval push.
    this.agentApprovals = new AgentApprovalEvents({
      services: options,
      notifications: this.notifications,
      onError: this.onError,
    });
  }
  init({
    audit,
    notifications,
    sessions,
    activity,
    pipelines,
    intervalMs = 2500,
    // A reported wait must last this long before it notifies, so an AgentPier
    // request for the same wait (a Codex approval) arrives first and wins.
    waitingGraceMs = 3000,
    now = Date.now,
    onError = () => {},
    requests = null,
    chat = null,
  }) {
    Object.assign(this, {
      requests,
      chat,
      audit,
      notifications,
      sessions,
      activity,
      pipelines,
      onError,
      waitingGraceMs,
      now,
    });
    // When each session last sent an approval or question push.
    this.requested = new Map();
    // Each session's current wait: when it began and whether it was handled.
    this.waits = new Map();
    // Sessions whose CLI reported its usage limit, until a turn succeeds again.
    this.limits = new Set();
    // Sessions whose CLI reports who starts its turns, and those with an owner's
    // prompt whose turn has not finished yet (ownerStarted).
    this.promptHooks = new Set();
    this.ownerTurns = new Set();
    // Request pushes held while an agent controls their session, by request ID.
    // Held only in memory. The broker announces a request once, even when it returns
    // after a restart or a socket reconnect, so collect() also holds every open
    // request of a controlled session it has not held or notified (reconcileHeld).
    this.held = new Map();
    // The requests this process has notified, so reconciliation never holds them again.
    this.announced = new Set();
    // Called with the listed sessions on every collect (the live `state` topic).
    this.sessionListeners = new Set();
    // Sessions whose CLI pushed a report since they were last checked.
    this.touched = new Set();
    if (intervalMs > 0) {
      this.timer = setInterval(() => this.poll().catch(onError), intervalMs);
      this.timer.unref();
    }
  }
  emit(event) {
    try {
      this.audit.append(event);
    } catch (error) {
      this.onError(error);
    }
    if (event.action === "request.created")
      this.requested.set(event.sessionId, this.now());
    if (event.action === "request.created")
      this.requestCreated(event).catch(this.onError);
    // An answered, handed-off or expired request no longer needs its held push.
    if (
      ["request.answered", "request.handed-off", "request.expired"].includes(
        event.action,
      ) &&
      event.outcome === "success"
    )
      this.held.delete(event.resourceId);
    if (event.action === "request.answered" || event.action === "request.handed-off")
      try {
        this.host.assistants?.workflows?.sessions?.requestEvent(event);
      } catch (error) {
        this.onError(error);
      }
  }
  /** The hook service of the mods, read late: it is set after this object exists. */
  hookService() {
    return this.host.hooks;
  }
  /** Whether a mod listens for finished turns (tracked even without a push device). */
  turnsWanted() {
    try {
      return !!this.hookService()?.has?.("session.turnFinished");
    } catch (error) {
      this.onError(error);
      return false;
    }
  }
  /** Announce an event to the mods; the hook service never throws, nor waits. */
  announce(point, payload, target) {
    try {
      this.hookService()?.emit(point, payload, target);
    } catch (error) {
      this.onError(error);
    }
  }
  /** Whether an agent controls the session now (its pushes are the agent's first). */
  controlled(sessionId) {
    try {
      return !!this.host.assistants?.workflows?.sessions?.controls?.(sessionId);
    } catch (error) {
      this.onError(error);
      return false;
    }
  }
  /**
   * A native question or approval. A session an agent controls holds the push until
   * the agent escalates it (releaseRequest), control ends or agentRequestHoldMs pass.
   */
  async requestCreated(event) {
    if (this.controlled(event.sessionId)) {
      this.held.set(event.resourceId, { event, since: this.now() });
      return;
    }
    await this.notifyRequest(event);
  }
  /** Notify a held request now with its stored event, then forget it. */
  async releaseRequest(requestId) {
    const held = this.held.get(requestId);
    if (!held) return;
    this.held.delete(requestId);
    await this.notifyRequest(held.event);
  }
  /** Release each held request whose session left agent control or whose hold ran out. */
  async releaseHeld() {
    const now = this.now();
    const due = [...this.held].filter(
      ([, { event, since }]) =>
        now - since >= agentRequestHoldMs || !this.controlled(event.sessionId),
    );
    await Promise.all(due.map(([id]) => this.releaseRequest(id).catch(this.onError)));
  }
  /**
   * Hold every open request of a controlled running session that this process has
   * neither held nor notified: one the broker kept quiet about after a restart, or
   * republished under the same ID after its socket reconnected.
   */
  reconcileHeld(running) {
    const controlled = [...running].filter((id) => this.controlled(id));
    if (!controlled.length) return;
    const sessions = new Set(controlled);
    const now = this.now();
    for (const entry of this.requests?.listAll?.() ?? [])
      if (
        entry.status === "pending" &&
        sessions.has(entry.sessionId) &&
        !this.held.has(entry.id) &&
        !this.announced.has(entry.id)
      )
        this.held.set(entry.id, {
          event: {
            action: "request.created",
            resourceType: "request",
            resourceId: entry.id,
            sessionId: entry.sessionId,
            kind: entry.kind,
            source: "system",
            outcome: "success",
            details: { kind: entry.kind },
          },
          since: now,
        });
  }
  /** A request's push: its session, and the question as a preview. */
  async notifyRequest(event) {
    this.announced.add(event.resourceId);
    if (this.announced.size > 10000)
      this.announced.delete(this.announced.values().next().value);
    const session = await Promise.resolve(this.sessions.get?.(event.sessionId)).catch(
      () => null,
    );
    const entry = this.requests?.listAll?.().find((e) => e.id === event.resourceId);
    await this.notifications.notify({
      kind: event.kind,
      eventId: event.resourceId,
      ...requestNotice(event, session, entry),
    });
  }
  /**
   * A CLI reported that its turn failed at its rate limit or usage quota: one push
   * per occurrence (until a turn succeeds again), with the CLI's own limit message and
   * its reset time as the preview. A session an agent controls wakes the agent instead.
   */
  async limited(sessionId, detail) {
    if (this.limits.has(sessionId)) return;
    this.limits.add(sessionId);
    if (this.limits.size > 1000) this.limits.delete(this.limits.values().next().value);
    if (this.controlled(sessionId)) return;
    const session = await Promise.resolve(this.sessions.get?.(sessionId)).catch(
      () => null,
    );
    if (!session) return;
    const change = this.transition(`limited:${sessionId}`, randomUUID());
    await this.notifications.notify({
      kind: "session-limited",
      eventId: change.eventId,
      ...sessionNotice(session),
      ...(typeof detail === "string" ? { preview: detail } : {}),
    });
  }
  /** Auto-resume could not bring a session back: once per interruption. */
  async resumeFailed(session, interruption) {
    if (this.closed || !session?.id) return;
    const at = typeof interruption?.at === "string" ? interruption.at : "";
    await this.notifications.notify({
      kind: "session-resume-failed",
      eventId: `resume-${createHash("sha256").update(`${session.id}:${at}`).digest("hex").slice(0, 40)}`,
      ...sessionNotice(session),
    });
  }
  /**
   * Whether the turn that just finished was the owner's, consumed once. A CLI that
   * never said who starts its turns (Codex, OpenCode, Claude without hooks) counts
   * every turn as the owner's, as before.
   */
  ownerStarted(sessionId) {
    if (!this.promptHooks.has(sessionId)) return true;
    const owner = this.ownerTurns.has(sessionId);
    this.ownerTurns.delete(sessionId);
    return owner;
  }
  transition(key, value) {
    const stored = this.notifications.observation(key);
    const previous = stored ? JSON.parse(stored) : null;
    const next = {
      value,
      sequence: (previous?.sequence || 0) + (previous?.value === value ? 0 : 1),
    };
    this.notifications.observe(key, JSON.stringify(next));
    return {
      changed: previous !== null && previous.value !== value,
      previous: previous?.value,
      eventId: createHash("sha256").update(`${key}:${next.sequence}`).digest("hex"),
    };
  }
  /**
   * A CLI pushed an activity report (hooks, Codex proxy, OpenCode plugin). A started
   * turn is remembered at once, so a turn that ends before the next poll still
   * notifies as finished, and the push is checked now instead of at the next interval.
   */
  nativeActivity(sessionId, event, { failure, detail, prompt } = {}) {
    if (this.closed || typeof sessionId !== "string") return;
    // Claude Code says who started a turn: the owner's prompt, or Claude's own input
    // (a background task's notification). From then on only the owner's turns end in
    // "Response ready" for this session.
    if (event === "UserPromptSubmit" && ["owner", "generated"].includes(prompt)) {
      this.promptHooks.add(sessionId);
      if (prompt === "owner") this.ownerTurns.add(sessionId);
      for (const set of [this.promptHooks, this.ownerTurns])
        if (set.size > 1000) set.delete(set.values().next().value);
    }
    if (failure === "usage-limit") this.limited(sessionId, detail).catch(this.onError);
    // A turn that finished normally ends the limit: the next one notifies again.
    else if (["Stop", "turn/completed"].includes(event)) this.limits.delete(sessionId);
    try {
      if (turnStarts.has(event)) {
        if (this.notifications.deviceCount?.() > 0)
          this.transition(`activity:${sessionId}`, "working");
        // The mods' own turn mark, apart from the notifications' mark above.
        if (this.turnsWanted()) this.transition(`turn:${sessionId}`, "working");
      }
    } catch (error) {
      this.onError(error);
    }
    // One check of the reporting sessions after the running poll, however many
    // pushes arrive meanwhile. Only they are read again (checkTouched); the other
    // sessions keep the interval.
    this.touched.add(sessionId);
    if (this.again) return;
    const check = async () => {
      while (this.pending) await this.pending.catch(() => {});
      this.again = null;
      return this.run(() => this.checkTouched());
    };
    // Never synchronous: `again` is set before check() clears it.
    this.again = Promise.resolve().then(check).catch(this.onError);
  }
  poll() {
    return this.run(() => this.collect());
  }
  /** Runs `job` unless a poll or check runs: one at a time, never two at once. */
  run(job) {
    if (this.pending || this.closed) return this.pending;
    this.pending = job().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }
  /**
   * Checks the sessions that pushed a report, as collect() checks each session.
   * Without a manager that reads single sessions, collects everything.
   */
  async checkTouched() {
    const ids = [...this.touched];
    this.touched.clear();
    if (!ids.length) return;
    if (typeof this.sessions.some !== "function") return this.collect();
    const enabled = this.notifications.status().subscriptions.length > 0;
    const sessions = await this.sessions.some(ids);
    const wanted = this.turnsWanted();
    const prefetched = this.prefetch(sessions, enabled || wanted);
    if (prefetched) await prefetched;
    for (const session of sessions) await this.observe(session, enabled, wanted);
  }
  /**
   * Reads together the activity observe() reads one by one below, so the screens
   * are captured by one tmux process (session-activity.js); observe() then finds
   * them in the reading cache.
   */
  prefetch(sessions, enabled) {
    const due = sessions.filter(
      (session) =>
        session.status === "running" &&
        !session.imported?.historyOnly &&
        session.purpose !== "login" &&
        session.tool !== "shell" &&
        (enabled || this.requested.has(session.id)),
    );
    // Nothing to read: no wait, so a collect without readings keeps its old pace.
    if (due.length < 2) return null;
    return Promise.all(
      due.map((session) => Promise.resolve(this.activity.read(session)).catch(() => {})),
    );
  }
  /**
   * Calls `listener(sessions, listedAt)` whenever collect() lists the sessions
   * (`listedAt`: the read stamp from before the listing); returns a stop.
   */
  onSessions(listener) {
    this.sessionListeners.add(listener);
    return () => this.sessionListeners.delete(listener);
  }
  async collect() {
    // Every session is read below, the reporting ones too.
    this.touched.clear();
    const enabled = this.notifications.status().subscriptions.length > 0;
    // When the listing began (server/lib/read-stamp.js): what a reader of the list saw.
    const listedAt = readStamp();
    const sessions = await this.sessions.list();
    for (const listener of [...this.sessionListeners])
      try {
        listener(sessions, listedAt);
      } catch (error) {
        this.onError(error);
      }
    const running = new Set(
      sessions.filter((session) => session.status === "running").map(({ id }) => id),
    );
    for (const map of [this.requested, this.waits])
      for (const id of map.keys()) if (!running.has(id)) map.delete(id);
    // A held request of a session that stopped can no longer be answered.
    for (const [id, { event }] of this.held)
      if (!running.has(event.sessionId)) this.held.delete(id);
    try {
      this.reconcileHeld(running);
    } catch (error) {
      this.onError(error);
    }
    if (this.held.size) await this.releaseHeld();
    const wanted = this.turnsWanted();
    const prefetched = this.prefetch(sessions, enabled || wanted);
    if (prefetched) await prefetched;
    for (const session of sessions) await this.observe(session, enabled, wanted);
    for (const run of this.pipelines.store.all()) this.pipeline(run);
    await this.agentApprovals.poll();
    try {
      await this.releaseFailures?.poll();
    } catch (error) {
      this.onError(error);
    }
  }
  /** One session's end, wait and finished turn, notified once each. */
  async observe(session, enabled, wanted = false) {
    if (
      session.imported?.historyOnly ||
      session.purpose === "login" ||
      session.tool === "shell"
    )
      return;
    const change = this.transition(`session:${session.id}`, session.status);
    if (change.changed && session.status === "stopped") {
      this.emit({
        action: "session.ended",
        resourceType: "session",
        resourceId: session.id,
        sessionId: session.id,
        source: "system",
        outcome: "success",
        details: { tool: session.tool },
      });
      await this.notifications.notify({
        kind: "session-ended",
        eventId: change.eventId,
        ...sessionNotice(session),
      });
    }
    if (session.status !== "running") return;
    if (!enabled && !wanted) {
      // Without devices nothing notifies; only a remembered request needs the
      // reading, to forget it once its session no longer waits.
      if (
        this.requested.has(session.id) &&
        (await this.activity.read(session)).state !== "waiting"
      )
        this.requested.delete(session.id);
      return;
    }
    const { state, source } = await this.activity.read(session);
    if (enabled) await this.waiting(session, state, source);
    else if (state !== "waiting") this.requested.delete(session.id);
    if (!["working", "idle"].includes(state)) return;
    if (wanted) this.trackTurn(session, state);
    // Without a device nothing below runs: the notifications' own mark stays untouched.
    if (!enabled) return;
    const activity = this.transition(`activity:${session.id}`, state);
    if (activity.changed && activity.previous === "working" && state === "idle") {
      this.emit({
        action: "session.completed",
        resourceType: "session",
        resourceId: session.id,
        sessionId: session.id,
        source: "system",
        outcome: "success",
        details: { kind: "completion", tool: session.tool },
      });
      // An agent's session wakes the agent instead (session-wakes.js); a turn a
      // background event started is no response to the owner.
      if (this.ownerStarted(session.id) && !this.controlled(session.id))
        await this.notifications.notify({
          kind: "session-completed",
          eventId: activity.eventId,
          ...sessionNotice(session),
          // Read only when a device shows previews.
          preview: () => replyPreview(this.chat, session),
        });
    }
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
  /** A CLI reported that it waits for the owner, outside AgentPier's own requests. */
  async waiting(session, state, source) {
    const waiting = state === "waiting";
    const change = this.transition(`waiting:${session.id}`, waiting);
    if (!waiting) {
      this.waits.delete(session.id);
      this.requested.delete(session.id);
      return;
    }
    const now = this.now();
    let wait = this.waits.get(session.id);
    // A wait already under way when AgentPier (re)started never notifies late.
    if (change.changed || !wait)
      this.waits.set(
        session.id,
        (wait = { since: now, eventId: change.eventId, done: !change.changed }),
      );
    // Only a reported wait counts: a terminal dialog the owner opened (a model
    // picker) is no reason to notify, and AgentPier's requests notify on their own.
    if (wait.done || source !== "hook" || now - wait.since < this.waitingGraceMs) return;
    wait.done = true;
    if (this.requested.get(session.id) >= wait.since - this.waitingGraceMs) return;
    // An agent's session wakes the agent instead (session-wakes.js).
    if (this.controlled(session.id)) return;
    await this.notifications.notify({
      kind: "session-waiting",
      eventId: wait.eventId,
      ...sessionNotice(session),
    });
  }
  pipeline(run) {
    try {
      this.observePipeline(run);
    } catch (error) {
      this.onError(error);
    }
  }
  observePipeline(run) {
    if (this.closed || run.imported?.historyOnly) return;
    const node = run.nodes?.find((node) => node.id === run.currentNodeId);
    const value = JSON.stringify([
      run.status,
      run.currentNodeId,
      run.currentAttemptId,
      node?.failReason,
      node?.gateDecision,
    ]);
    const change = this.transition(`pipeline:${run.id}`, value);
    if (!change.changed) return;
    const ended = Object.hasOwn(pipelineEnded, run.status);
    if (!ended && run.status !== "awaiting-human") return;
    this.emit({
      action: ended ? pipelineEnded[run.status] : "pipeline.updated",
      resourceType: "pipeline",
      resourceId: run.id,
      ...(run.projectId ? { projectId: run.projectId } : {}),
      source: "system",
      outcome: run.status === "failed" ? "failure" : "success",
      details: { kind: ended ? "completion" : "gate" },
    });
    if (ended)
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
    // A cancelled run was stopped on purpose; it notifies nobody.
    if (run.status === "cancelled") return;
    this.notifications
      .notify({
        kind: ended ? `pipeline-${run.status}` : "pipeline-gate",
        eventId: change.eventId,
        ...runNotice(run, !ended),
      })
      .catch(this.onError);
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    // Waits for the running poll only to let it finish: its failure already went to
    // onError from the poll's own caller, and must not abort the shutdown after it.
    await this.again;
    await this.pending?.catch(() => {});
  }
}
