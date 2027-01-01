import { RunSteps } from "./run-steps.js";
import { cronResultText } from "./cron-result-text.js";
import { hookPrompt } from "./agent-hook-prompt.js";
import {
  effectiveRights,
  hookEligible,
  hookTools,
  readsBeyondGuard,
} from "./agent-hook-rights.js";
import { assistantProblem, textValue } from "./assistant-validation.js";
import { askingShellLevels } from "./native-capabilities.js";
import { routineTimeoutSeconds } from "./native-routines.js";
import { pairedChannel, telegramTarget } from "./routine-targets.js";
import { agentName } from "./reminder-audience.js";
import { hookReport } from "./agent-hook-reports.js";
import { telegramMessages } from "../assistant-channels/telegram-messages.js";
import {
  anyHostReady,
  hostReady,
  sharedHostFrameEvent,
  ownProcess,
  routineRunOf,
  runtimeFor,
} from "./runtimes/runtime-for.js";
import { chatTarget, hookEventOf, hookMarker } from "./routine-definition.js";
import { runFailure } from "./routine-failures.js";

// The routine a run session belongs to (routines.runOf), lower-cased.
const jobOf = (sessionKey) => routineRunOf(null, sessionKey)?.routineId.toLowerCase();
/** The minutes a hook event's run had (hookRunSeconds). */
export const runMinutes = (event) =>
  Math.round((event?.runSeconds || routineTimeoutSeconds) / 60);
// OpenClaw's silent-reply token; an empty reply is just as silent.
const silent = (text) => !text?.trim() || text.trim() === "NO_REPLY";
// A run times out after five minutes, or on OpenClaw after 30 when its shell may ask
// the owner ("approval", and "review" for what its reviewer does not settle) (OpenClaw's exec approvals expire after 30 minutes as well), so the owner
// has time to decide. Hermes enforces no run budget and its questions wait at most
// five minutes (hermes-approval-queue.js), so its runs keep five. An event unsettled
// for three times its run's budget lost its completion (AgentPier or the Gateway
// restarted).
export const approvalRunSeconds = 1800;
export const hookRunSeconds = (effective, agent) =>
  askingShellLevels.includes(effective.shell) && !ownProcess(agent)
    ? approvalRunSeconds
    : routineTimeoutSeconds;
const staleMs = (event) => 3 * (event.runSeconds || routineTimeoutSeconds) * 1000;
const sweepFloorMs = 60000;
const unsettled = (event) => ["pending", "running"].includes(event?.status);
// Exec approvals that ended without the owner's decision, or still wait for it.
const undecided = new Set(["awaiting_approval", "cancelled", "expired"]);

/**
 * The runs of hook events: one disabled one-shot routine per accepted event, forced
 * to run at once in the agent's main chat with only the hook's tools, and removed
 * after its completion webhook (`/hook-complete/<event row id>`). The completion is
 * recorded on the event (reply, the tool steps observed, what was notified) and, with
 * Notify, sent as a push notice and to the paired Telegram chat.
 */
export class HookRuns {
  constructor(hooks) {
    this.hooks = hooks;
    this.assistants = hooks.assistants;
    this.reminders = hooks.reminders;
    // Tool steps of running hook events, from the Gateway's `agent` frames.
    this.steps = new RunSteps();
    // Events whose completion is being handled (a webhook retry may overlap it).
    this.completing = new Set();
    // The next sweep for events still unsettled after a reconcile (an interrupted
    // run whose completion may never come); replaced by each reconcile.
    this.sweep = null;
    this.later = (run, ms) => setTimeout(run, ms).unref();
  }
  /** The clock event times are kept in. */
  now() {
    return this.hooks.events.now();
  }
  // The routines sub-port of the runtime of `agent` (or its id), read at each call.
  scheduler(agent) {
    const read =
      typeof agent === "string" ? this.assistants.store.getAssistant(agent) : agent;
    return runtimeFor(read, this.assistants.runtime).routines;
  }
  /**
   * Creates and forces the event's job; throws when it could not be started (config
   * apply, cron.add or cron.run failed, or OpenClaw refused the run).
   */
  start(admitted, event) {
    return this.assistants.admit(async () => {
      const { events } = this.hooks;
      // Paused, deleted or no longer eligible since the endpoint checked: no run.
      const hook = this.hooks.store.get(admitted.id);
      const agent = this.assistants.store.getAssistant(admitted.assistantId);
      if (!hook?.enabled || !hookEligible(agent))
        throw assistantProblem("unavailable", 503);
      this.assistants.requireReady(agent);
      // Whether the run reads the agent's secrets is decided now. Without Secrets, a
      // run that reaches files past the file-tool guard (shell, coding, MCP) starts
      // only once the file is gone, and it stays away until its event settles; a file
      // that cannot be withheld fails the start (the apply below then leaves it out of
      // the agent's instructions). Any other run keeps the file in place for the
      // agent's other chats; the tool guard refuses its own reads of it.
      const early = effectiveRights(hook.rights, this.hooks.ceiling(agent));
      const withheld = !early.secrets && readsBeyondGuard(early);
      events.patch(event.id, {
        secretsRead: early.secrets,
        ...(withheld && { secretsWithheld: true }),
      });
      if (withheld) await this.hooks.syncSecrets(agent.id);
      // The agent's live tools and shell level are current before its run starts.
      await this.assistants.config.apply(agent.id);
      const ceiling = this.hooks.ceiling(agent);
      const effective = effectiveRights(hook.rights, ceiling);
      const runSeconds = hookRunSeconds(effective, agent);
      const connection = await this.reminders.start();
      const conversation = await this.reminders.openMain(agent.id);
      const job = await this.scheduler(agent).add({
        routine: {
          name: `Hook ${hook.name}`,
          marker: hookMarker(event.id),
          agentId: agent.runtimeAgentId,
          enabled: false,
          keepAfterRun: true,
          // Never due: the run is forced below.
          schedule: { kind: "cron", expression: "0 0 1 1 *", timezone: "UTC" },
          wakeNow: true,
          alertOnFailure: false,
          target: chatTarget(conversation.runtimeSessionKey),
          prompt: {
            text: hookPrompt({
              hook,
              payloadText: events.payload(event.id) ?? "",
              contentType: event.contentType,
              test: event.test === true,
              secretsClosed: !early.secrets && this.hooks.ceiling(agent).secrets,
            }),
            timeoutSeconds: runSeconds,
            fullContext: true,
            tools: hookTools(effective, ceiling),
          },
          // Committed into the main chat; the webhook hands the result here.
          delivery: { kind: "chat", url: `${connection.url}/hook-complete/${event.id}` },
        },
      });
      if (!job?.id) throw assistantProblem("unavailable", 503);
      // Running before the run starts: its completion may come back at once.
      events.patch(event.id, {
        status: "running",
        jobId: job.id,
        conversationId: conversation.id,
        startedAt: Date.now(),
        runSeconds,
      });
      let ran;
      try {
        ran = await this.scheduler(agent).run({ id: job.id, force: true });
      } catch (error) {
        await this.removeJob(job.id, agent);
        throw error;
      }
      // A refused run is a failed start: the sender's retry must run.
      if (ran.refused) {
        await this.removeJob(job.id, agent);
        throw assistantProblem("unavailable", 503);
      }
      // A completion that never comes is settled by the sweep.
      if (!this.sweep) this.schedule();
      return events.get(event.id);
    });
  }
  // `agent`: the agent (or its id) whose runtime holds the job. The job of a settled
  // event goes with `keepCommands`: what its run started in the background outlives it.
  removeJob(id, agent, { keepCommands = false } = {}) {
    return Promise.resolve()
      .then(() =>
        this.scheduler(agent).remove({ id, ...(keepCommands && { keepCommands }) }),
      )
      .catch(() => {});
  }
  /** The completion webhook of an event's job. */
  async complete(id, completion) {
    const event = this.hooks.events.get(id);
    if (!event) return;
    if (
      !completion ||
      !event.jobId ||
      completion.jobId !== event.jobId ||
      !Number.isSafeInteger(completion.runAtMs) ||
      completion.runAtMs < 0 ||
      !["ok", "error"].includes(completion.status)
    )
      throw assistantProblem("invalid", 403);
    // A replay of a settled event, or one arriving while the first is handled,
    // changes nothing.
    if (event.status !== "running" || this.completing.has(id)) return;
    this.completing.add(id);
    try {
      await this.settle(event, completion);
    } finally {
      this.completing.delete(id);
    }
  }
  /** Records the run's result on its event, notifies and removes its job. */
  async settle(event, completion) {
    const { events, store } = this.hooks;
    let agent;
    try {
      agent = this.assistants.store.getAssistant(event.assistantId);
    } catch {
      // The agent is gone: nothing to tell anyone, but the event and job settle.
      this.fail(event);
      return this.removeJob(event.jobId, null);
    }
    const ok = completion.status === "ok";
    // A run that timed out while the owner had not decided its shell command.
    const approvalTimeout = !ok && this.timedOutOnApproval(event, completion);
    const summary = typeof completion.summary === "string" ? completion.summary : "";
    if (ok) textValue(summary, 65536, true);
    const text = ok
      ? await cronResultText({
          supervisor: this.assistants.runtime,
          agentId: agent.runtimeAgentId,
          event: { ...completion, summary },
        })
      : null;
    // The hook deleted meanwhile: its event is a tombstone (HookEvents.forget) and
    // settles as it is, without a result or notice.
    if (events.get(event.id)?.status !== "running")
      return this.removeJob(event.jobId, agent, { keepCommands: true });
    const hook = store.get(event.hookId);
    const quiet = ok && silent(text);
    // What the hook may do now: paused or lost rights since it started notify nobody.
    const effective =
      hook?.enabled && hookEligible(agent)
        ? effectiveRights(hook.rights, this.hooks.ceiling(agent))
        : { notify: false, telegram: false };
    const conversation =
      this.reminders.mainConversation(agent.id) ||
      (event.conversationId && { id: event.conversationId });
    if (conversation && !quiet)
      this.reminders.results.record({
        id: `${completion.jobId}:${completion.runAtMs}`,
        conversationId: conversation.id,
        bindingId: event.hookId,
        kind: "hook",
        name: hook?.name || "",
        runAtMs: completion.runAtMs,
        at: Date.now(),
        status: ok ? "ok" : "error",
        ...(ok && {
          text: text.trim(),
          committed: completion.deliveryStatus === "delivered",
        }),
      });
    const notify = effective.notify && !quiet && !!conversation;
    const telegram =
      notify &&
      effective.telegram &&
      this.toTelegram(agent, event, hook, ok && text, conversation.id, approvalTimeout);
    events.patch(event.id, {
      status: ok ? "done" : "failed",
      ...(approvalTimeout && { failure: "approval-timeout" }),
      ...(quiet && { silent: true }),
      reply: ok && !quiet ? text.trim() : null,
      activity: this.activity(event),
      notified: { push: notify, telegram },
      completedAt: Date.now(),
    });
    this.hooks.releaseSecrets(event.assistantId);
    if (hook && !quiet && !event.test) this.report(hook, event, ok, text);
    if (notify)
      Promise.resolve()
        .then(() =>
          this.hooks.notifications?.notify({
            kind: "agent-routine",
            assistantId: agent.id,
            conversationId: conversation.id,
            eventId: `hook-${event.id}`,
            label: agentName(this.assistants, agent.id),
            ...(telegram ? { telegram: true } : {}),
          }),
        )
        .catch(() => {});
    await this.removeJob(event.jobId, agent, { keepCommands: true });
    this.assistants.changed({ conversationId: conversation?.id });
  }
  /** A permanent member's result reaches its lead (agent-hook-reports.js). */
  report(hook, event, ok, text) {
    try {
      const teams = this.assistants.teams;
      if (
        hookReport(
          { teams: teams?.store, assistants: this.assistants, hooks: this.hooks },
          hook,
          { ...event, status: ok ? "done" : "failed" },
          text,
        )
      ) {
        this.assistants.changed();
        teams.requests?.advance().catch(() => {});
      }
    } catch (error) {
      console.error("Hook report to the lead failed:", error?.message);
    }
  }
  /**
   * Whether a failed run hit its time limit while one of its exec approvals waited
   * for the owner, or ended undecided with the run (the run's session key names the
   * event's job).
   */
  timedOutOnApproval(event, completion) {
    if (runFailure(completion)?.reason !== "timeout" || !event.jobId) return false;
    const job = event.jobId.toLowerCase();
    const actions = this.assistants.workflows?.store?.list?.(event.assistantId) || [];
    return actions.some(
      (a) =>
        a.payload?.action === "exec" &&
        (undecided.has(a.state) ||
          // A cancel at the run's end that history could not tell from a decline;
          // the owner's own deny always names a resolver or is recorded by decideExec.
          (a.state === "declined" && a.result?.unattributed === true)) &&
        jobOf(a.payload.sessionKey) === job,
    );
  }
  /** The reply, or a failure line, to the owner's paired chat; whether it was queued. */
  toTelegram(agent, event, hook, text, conversationId, approvalTimeout = false) {
    const channel = pairedChannel(this.hooks.routines.channels, agent.id);
    if (!channel) return false;
    try {
      this.hooks.routines.channels.outbox.enqueue({
        key: `hook:${event.id}`,
        kind: "hook",
        source: {
          assistantId: agent.id,
          ...telegramTarget(channel),
          hookEventId: event.id,
        },
        text: text
          ? text.trim()
          : this.failureLine(channel, event, hook, approvalTimeout),
        // Only the failure line is AgentPier wording; it links to the chat's events.
        localized: !text,
        ...(text
          ? {}
          : {
              path: `/agents/${encodeURIComponent(agent.id)}/chats/${encodeURIComponent(conversationId)}`,
            }),
      });
      return true;
    } catch (error) {
      console.error("Hook result to Telegram failed:", error?.message);
      return false;
    }
  }
  // The failure line in the paired chat's language.
  failureLine(channel, event, hook, approvalTimeout) {
    const copy = telegramMessages(channel).hooks;
    return approvalTimeout
      ? copy.approvalTimedOut(hook.name, runMinutes(event))
      : copy.failed(hook.name);
  }
  /** The observed tool steps of the event's run (never arguments), then forgotten. */
  activity(event) {
    const job = event.jobId.toLowerCase();
    const runs = this.steps.list().filter(([, sessionKey]) => jobOf(sessionKey) === job);
    const steps = runs.flatMap(([runId]) =>
      this.steps
        .view(runId)
        .steps.filter((step) => step.kind === "tool")
        .map(({ tool, state, label }) => ({ tool, state, label })),
    );
    for (const [runId] of runs) this.steps.end(runId);
    return steps;
  }
  /** A Gateway `agent` frame: tool steps of running hook events only. */
  observe(payload) {
    if (payload?.stream !== "item") return;
    const job = jobOf(payload.sessionKey);
    if (!job) return;
    // An indexed lookup; any other cron session (routines) ends here.
    const event = this.hooks.events.byJob(job);
    if (event?.status !== "running") return;
    let agent;
    try {
      agent = this.assistants.store.getAssistant(event.assistantId);
    } catch {
      return;
    }
    const run = routineRunOf(agent, payload.sessionKey);
    if (!run || run.agentId.toLowerCase() !== agent?.runtimeAgentId?.toLowerCase())
      return;
    if (event.sessionKey !== payload.sessionKey)
      this.hooks.events.patch(event.id, { sessionKey: payload.sessionKey });
    // The hub hands on OpenClaw's own frame; RunSteps reads the normalized event.
    this.steps.observe(sharedHostFrameEvent({ event: "agent", payload }));
  }
  /**
   * On every Gateway ready, and whenever a Hermes agent's own set became ready: events
   * whose completion was lost are failed, and hook jobs of missing or settled events
   * are removed unless they still run. Only runtimes that take calls are read: an
   * event waits while the runtime its job runs on is away (`listed`).
   */
  reconcile() {
    return this.assistants.admit(async () => {
      const supervisor = this.assistants.runtime;
      if (!anyHostReady(supervisor)) return;
      const shared = hostReady(supervisor);
      const { events } = this.hooks;
      const jobs = (await this.hookJobs(shared)).filter(
        (job) => hookEventOf(job) !== null,
      );
      const running = (job) => Number.isFinite(job.runState?.runningAtMs);
      const live = new Set(jobs.filter(running).map(hookEventOf));
      let changed = false;
      for (const event of events.unsettled()) {
        if (this.now() - event.receivedAt < staleMs(event) || live.has(event.id))
          continue;
        if (!this.listed(event, shared)) continue;
        this.fail(event);
        changed = true;
      }
      for (const job of jobs) {
        if (running(job) || unsettled(events.get(hookEventOf(job)))) continue;
        await this.removeJob(job.id, job.owner, { keepCommands: true });
      }
      // Tombstones of deleted hooks age out here (live hooks prune on admit).
      events.expire();
      if (changed) this.assistants.changed();
      this.schedule();
    });
  }
  // Whether the jobs of `event`'s agent were read: a live Hermes agent's while its
  // own set takes calls, every other's (OpenClaw's, a gone agent's) while OpenClaw does.
  listed(event, shared) {
    const owner = this.ownerOf(event);
    return owner && ownProcess(owner) && !owner.archivedAt
      ? hostReady(this.assistants.runtime, owner)
      : shared;
  }
  /**
   * Every agent's routines (OpenClaw's in one listing, while `shared`: its Gateway
   * takes calls) with `owner`, the agent whose own runtime holds them (null for
   * OpenClaw's): a Hermes agent's while its process set takes calls.
   */
  async hookJobs(shared = true) {
    const jobs = shared
      ? (await this.reminders.jobs(null)).map((job) => ({ ...job, owner: null }))
      : [];
    for (const agent of this.assistants.store.listAssistants()) {
      if (!ownProcess(agent) || !hostReady(this.assistants.runtime, agent)) continue;
      const own = await this.reminders.jobs(agent).catch(() => []);
      jobs.push(...own.map((job) => ({ ...job, owner: agent })));
    }
    return jobs;
  }
  /**
   * Sweeps again once the first event still unsettled can be stale: a run that a
   * restart interrupted is younger than the window at the ready that follows it. At
   * most once a minute: a job the Gateway still reports running is not stale.
   */
  schedule() {
    clearTimeout(this.sweep);
    this.sweep = null;
    const pending = this.hooks.events.unsettled();
    if (!pending.length) return;
    const due = Math.min(...pending.map((event) => event.receivedAt + staleMs(event)));
    const wait = Math.max(sweepFloorMs, due - this.now() + 1000);
    this.sweep = this.later(() => {
      this.sweep = null;
      this.reconcile().catch(() => {});
    }, wait);
  }
  close() {
    clearTimeout(this.sweep);
    this.sweep = null;
  }
  // The agent of an event while it exists, else null (its jobs ran on OpenClaw's).
  ownerOf(event) {
    try {
      return this.assistants.store.getAssistant(event.assistantId);
    } catch {
      return null;
    }
  }
  /** Settles an event whose completion never came; its observed steps are kept. */
  fail(event) {
    this.hooks.events.patch(event.id, {
      status: "failed",
      completedAt: Date.now(),
      activity: event.jobId ? this.activity(event) : [],
    });
    this.hooks.releaseSecrets(event.assistantId);
  }
  /** A deleted hook: the jobs of its unsettled events (read before they are forgotten). */
  async cancel(hookId) {
    const events = this.hooks.events
      .unsettled()
      .filter((event) => event.hookId === hookId && event.jobId);
    return Promise.all(
      events.map((event) => this.removeJob(event.jobId, this.ownerOf(event))),
    );
  }
}
