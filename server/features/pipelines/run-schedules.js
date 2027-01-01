import { createHash, randomUUID } from "node:crypto";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { taskValue } from "./run-queue.js";
import { ScheduleStore } from "./schedule-store.js";
import {
  clockTurnedBack,
  dueOccurrence,
  nextOccurrence,
  scheduleWhen,
} from "./schedule-times.js";

const copy = serverMessages.pipelineSchedules;
export const MAX_SCHEDULES = 20;

const refused = (error) => [400, 403, 404, 409].includes(error.status);

/**
 * The owner's pipeline schedules: each adds an item to its project's run queue when it
 * is due, and only the queue starts runs. A due time is recorded together with the run
 * id reserved for it before the item is added, so a restart in between adds the same
 * item (finish) and never a second one. While the schedule's previous run is not over,
 * a due time is skipped. A start that fails shows on the schedule and notifies the
 * owner once, until a run of it starts again.
 */
export class PipelineSchedules {
  constructor({
    dataDir,
    queue,
    engine,
    definitions,
    projects,
    // The branch a project's runs start from, or null for the queue's own default.
    baseBranch = async () => null,
    notifications = () => null,
    onChange = () => {},
    onError = () => {},
    log,
    now = Date.now,
    intervalMs = 10_000,
  }) {
    Object.assign(this, { queue, engine, definitions, projects, baseBranch });
    Object.assign(this, { notifications, onChange, onError, now, intervalMs });
    this.store = new ScheduleStore({ dataDir, now, log, onChange });
    this.closed = false;
    this.pending = null;
  }
  start() {
    if (this.closed || this.timer || !(this.intervalMs > 0)) return;
    // What the queue did since the last stop, or before this service existed.
    for (const projectId of new Set(this.store.all().map((entry) => entry.projectId)))
      this.queueChanged(projectId);
    void this.run();
    this.timer = setInterval(() => void this.run(), this.intervalMs);
    this.timer.unref?.();
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
  }

  // ── what the owner sees and does ───────────────────────────────────────────

  /** A project's schedules with the host's time zone, which their times are in. */
  view(projectId) {
    this.projects(projectId);
    return {
      projectId,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      schedules: this.store.of(projectId).map((entry) => this.present(entry)),
    };
  }
  present(entry) {
    let { pipelineName } = entry;
    try {
      pipelineName = this.definitions.getPipeline(entry.pipelineId).name;
    } catch {
      // Deleted: the name it had when it was chosen.
    }
    return {
      id: entry.id,
      projectId: entry.projectId,
      pipelineId: entry.pipelineId,
      pipelineName,
      task: entry.task,
      when: entry.when,
      paused: entry.paused,
      nextRunAt: entry.paused ? null : nextOccurrence(entry.when, entry, this.now()),
      lastRun: entry.run && {
        id: entry.run.id,
        at: entry.run.at,
        ...this.runState(entry.run),
      },
      skippedAt: entry.skippedAt,
      error: entry.error && { message: entry.error.message, at: entry.error.at },
    };
  }
  /** The run's status, else its queue item's state; `deleted` once both are gone. */
  runState(run) {
    const status = this.runStatus(run.id);
    if (status) return { status };
    const state = run.pending ? "queued" : this.queue.find(run.id)?.state;
    return { state: !state || state === "started" ? "deleted" : state };
  }
  runStatus(id) {
    try {
      return this.engine.store.get(id).status;
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }
  /** Whether the schedule's previous run is queued, runs or waits for the owner. */
  unfinished(run) {
    if (!run) return false;
    const { status, state } = this.runState(run);
    return status
      ? ["running", "awaiting-human"].includes(status)
      : ["queued", "starting"].includes(state);
  }
  get(projectId, id) {
    const found = typeof id === "string" ? this.store.find(id) : null;
    if (found?.projectId !== projectId) throw problem(copy.notFound, 404);
    return found;
  }
  input(body) {
    const when = scheduleWhen(body?.when);
    if (!when) throw problem(copy.invalidWhen);
    if (body.paused !== undefined && typeof body.paused !== "boolean")
      throw problem(copy.invalidPaused);
    return { task: taskValue(body.task), when, paused: body.paused === true };
  }
  // The pipeline must be startable when it is chosen; a later change fails its start.
  pipeline(id) {
    const { pipeline } = this.definitions.snapshot(id);
    return { pipelineId: pipeline.id, pipelineName: pipeline.name };
  }
  create(projectId, body) {
    this.queue.open();
    this.queue.startGuard?.(projectId);
    this.projects(projectId);
    const checked = { ...this.input(body), ...this.pipeline(body.pipelineId) };
    if (this.store.of(projectId).length >= MAX_SCHEDULES)
      throw problem(copy.tooMany, 409);
    const at = this.now();
    return this.present(
      this.store.insert({
        ...checked,
        id: randomUUID(),
        projectId,
        createdAt: at,
        updatedAt: at,
        countFrom: at,
      }),
    );
  }
  /**
   * Replaces a schedule, `paused` included. It counts from now on, so neither an edit
   * nor a resume runs an earlier time; a time already due is handled first, as saved.
   */
  async update(projectId, id, body) {
    this.queue.open();
    this.get(projectId, id);
    const checked = this.input(body);
    await this.run();
    const saved = this.get(projectId, id);
    const moved = body.pipelineId !== saved.pipelineId;
    if (moved) Object.assign(checked, this.pipeline(body.pipelineId));
    const retimed = JSON.stringify(checked.when) !== JSON.stringify(saved.when);
    const at = this.now();
    return this.present(
      this.store.patch(id, {
        ...checked,
        updatedAt: at,
        countFrom: Math.max(at, saved.countFrom),
        ...(retimed ? { lastDay: null } : {}),
        // Another pipeline: the old one's failure says nothing about it.
        ...(moved ? { error: null, notified: false } : {}),
      }),
    );
  }
  remove(projectId, id) {
    this.get(projectId, id);
    this.store.remove(id);
  }
  /** Adds a run now, also while paused; the due times stay as they are. */
  async startNow(projectId, id) {
    this.queue.open();
    const baseBranch = await this.base(this.get(projectId, id));
    const entry = this.get(projectId, id);
    if (this.unfinished(entry.run)) throw problem(copy.unfinished, 409);
    this.queue.startGuard?.(projectId);
    this.queue.check(projectId, this.item(entry, baseBranch));
    this.enqueue(entry, baseBranch);
    return this.present(this.get(projectId, id));
  }

  // ── the clock ──────────────────────────────────────────────────────────────

  /** One pass over every schedule; a call during a pass joins it. Never rejects. */
  run() {
    if (this.closed) return Promise.resolve();
    this.pending ??= this.pass().finally(() => (this.pending = null));
    return this.pending;
  }
  async pass() {
    for (const { id } of this.store.all()) {
      if (this.closed) return;
      try {
        await this.check(id);
      } catch (error) {
        if (!this.closed) this.onError(error);
      }
    }
  }
  // The due time to handle now, or null.
  due(entry) {
    if (!entry || entry.paused) return null;
    return dueOccurrence(entry.when, entry, this.now());
  }
  async check(id) {
    let entry = this.store.find(id);
    if (!entry || this.deleting(entry.projectId)) return;
    if (!entry.run?.pending) {
      if (clockTurnedBack(entry, this.now()))
        entry = this.store.patch(id, { countFrom: this.now(), lastDay: null });
      if (!this.due(entry)) return;
    }
    const baseBranch = await this.base(entry);
    // Edited, paused, deleted or started by hand while Git was asked.
    entry = this.store.find(id);
    if (this.closed || !entry) return;
    if (entry.run?.pending) return this.finish(entry, baseBranch);
    const due = this.due(entry);
    if (!due) return;
    const handled = { countFrom: due.at, lastDay: due.day };
    if (this.unfinished(entry.run))
      return void this.store.patch(id, { ...handled, skippedAt: due.at });
    try {
      this.queue.check(entry.projectId, this.item(entry, baseBranch));
    } catch (error) {
      if (error.status === 503) throw error;
      return this.fail(entry, error, handled);
    }
    this.enqueue(entry, baseBranch, handled);
  }
  // A project whose folder is being deleted starts nothing and reports nothing.
  deleting(projectId) {
    try {
      this.queue.startGuard?.(projectId);
      return false;
    } catch {
      return true;
    }
  }
  async base(entry) {
    try {
      return await this.baseBranch(this.projects(entry.projectId));
    } catch {
      // No project, no repository or no remote: the queue decides, or refuses.
      return null;
    }
  }
  item(entry, baseBranch) {
    return { pipelineId: entry.pipelineId, task: entry.task, baseBranch };
  }
  /** Records the reserved run id (and the due time), then adds the item. */
  enqueue(entry, baseBranch, handled = {}) {
    const previous = entry.run?.id;
    const reserved = this.store.patch(entry.id, {
      ...handled,
      run: { id: randomUUID(), at: this.now(), pending: true },
      skippedAt: null,
      error: null,
    });
    // An item whose start failed makes room for this one, so failures never pile up.
    if (previous && this.queue.find(previous)?.state === "failed")
      this.queue.remove(entry.projectId, previous);
    this.finish(reserved, baseBranch);
  }
  /** Adds the item of a recorded run id unless the queue or the engine has it already. */
  finish(entry, baseBranch) {
    const { pending: _pending, ...run } = entry.run;
    if (!this.queue.find(run.id) && !this.runStatus(run.id))
      try {
        this.queue.add(entry.projectId, this.item(entry, baseBranch), {
          id: run.id,
          source: { kind: "schedule", id: entry.id },
        });
      } catch (error) {
        // Anything but a refusal (a full disk) keeps the id; the next pass adds it.
        if (!refused(error)) throw error;
        return this.fail(entry, error, { run: null });
      }
    this.store.patch(entry.id, { run });
    this.queueChanged(entry.projectId);
  }

  // ── failures ───────────────────────────────────────────────────────────────

  /** Shows a failed start on the schedule; the first one since a run started notifies. */
  fail(entry, error, changes = {}) {
    if (!refused(error)) this.onError(error);
    const message = refused(error)
      ? String(error.message).slice(0, 500)
      : serverMessages.pipelineQueue.startFailed;
    const at = this.now();
    this.store.patch(entry.id, {
      ...changes,
      error: { message, at, ...(error.runId ? { runId: error.runId } : {}) },
      notified: true,
    });
    if (entry.notified) return;
    const shown = this.present(entry);
    Promise.resolve()
      .then(() =>
        this.notifications()?.notify({
          kind: "schedule-failed",
          eventId: createHash("sha256")
            .update(`pipeline-schedule:${entry.id}:${at}`)
            .digest("hex"),
          projectId: entry.projectId,
          scheduleId: entry.id,
          label: shown.pipelineName,
        }),
      )
      .catch(this.onError);
  }
  /**
   * The queue of a project changed: a schedule's item whose start the queue could not
   * make fails the schedule, and one that started ends its failure.
   */
  queueChanged(projectId) {
    if (this.closed || !this.store.ownsProject(projectId)) return;
    for (const entry of this.store.of(projectId)) {
      if (!entry.run || entry.run.pending || entry.run.started) continue;
      const item = this.queue.find(entry.run.id);
      // Without its item (an older one leaves the list) the run itself tells.
      if (item?.state === "started" || (!item && this.runStatus(entry.run.id)))
        this.store.patch(entry.id, {
          run: { ...entry.run, started: true },
          error: null,
          notified: false,
        });
      else if (item?.state === "failed" && entry.error?.runId !== item.id)
        this.fail(
          entry,
          Object.assign(problem(item.error || "", 409), { runId: item.id }),
        );
    }
    this.onChange(projectId);
  }
  /** A run changed or was deleted: the schedule that shows it changes too. */
  runChanged(runId) {
    if (this.closed) return;
    for (const entry of this.store.list)
      if (entry.run?.id === runId) this.onChange(entry.projectId);
  }
}
