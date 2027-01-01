import fs from "node:fs";
import path from "node:path";
import { readJSON, writePrivateText } from "../../lib/storage.js";
import { scheduleWhen } from "./schedule-times.js";

const VERSION = 1;
const plain = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const idText = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(value);
const stamp = (value) => (Number.isFinite(value) ? value : null);

// The last run a schedule reserved: `pending` until the queue holds its item, `started`
// once the queue started it.
function lastRun(value) {
  if (!plain(value) || !idText(value.id)) return null;
  return {
    id: value.id,
    at: stamp(value.at) ?? 0,
    ...(value.pending === true ? { pending: true } : {}),
    ...(value.started === true ? { started: true } : {}),
  };
}

/**
 * One saved schedule, or null when it is not valid. Without a `countFrom` (a restored
 * backup, operations/restore-data.js) it counts from `now`, so no earlier time runs.
 */
function schedule(value, now) {
  if (!plain(value) || !idText(value.id) || !idText(value.projectId)) return null;
  if (!idText(value.pipelineId) || typeof value.task !== "string" || !value.task.trim())
    return null;
  const when = scheduleWhen(value.when);
  if (!when || typeof value.paused !== "boolean") return null;
  const { error } = value;
  return {
    id: value.id,
    projectId: value.projectId,
    pipelineId: value.pipelineId,
    pipelineName: typeof value.pipelineName === "string" ? value.pipelineName : "",
    task: value.task,
    when,
    paused: value.paused,
    createdAt: stamp(value.createdAt) ?? now,
    updatedAt: stamp(value.updatedAt) ?? now,
    countFrom: stamp(value.countFrom) ?? now,
    lastDay:
      stamp(value.countFrom) !== null && typeof value.lastDay === "string"
        ? value.lastDay
        : null,
    run: lastRun(value.run),
    skippedAt: stamp(value.skippedAt),
    error:
      plain(error) && typeof error.message === "string"
        ? {
            message: error.message,
            at: stamp(error.at) ?? 0,
            ...(idText(error.runId) ? { runId: error.runId } : {}),
          }
        : null,
    notified: value.notified === true,
  };
}

/** The pipeline schedules of every project, in pipeline-schedules.json. */
export class ScheduleStore {
  constructor({ dataDir, now = Date.now, log = () => {}, onChange = () => {} }) {
    Object.assign(this, { now, onChange });
    this.file = path.join(dataDir, "pipeline-schedules.json");
    this.list = [];
    let saved;
    try {
      saved = readJSON(this.file, null);
      if (saved === null) return;
      if (saved.version !== VERSION || !Array.isArray(saved.schedules)) throw Error();
    } catch {
      // Damaged, or written by a newer version: kept aside, never overwritten.
      fs.renameSync(this.file, `${this.file}.unusable-${Date.now()}`);
      log("pipeline-schedules: unusable file set aside");
      return;
    }
    for (const entry of saved.schedules) {
      const checked = schedule(entry, this.now());
      if (checked && !this.find(checked.id)) this.list.push(checked);
    }
    const dropped = saved.schedules.length - this.list.length;
    if (dropped) log(`pipeline-schedules: dropped-invalid count=${dropped}`);
    // A restored schedule counts from this start on, not from each later one.
    if (saved.schedules.some((entry) => stamp(entry?.countFrom) === null))
      this.save(this.list);
  }
  /** Durable: a power cut must not forget a due time whose item the queue kept. */
  save(list) {
    const text = JSON.stringify({ version: VERSION, schedules: list }, null, 2) + "\n";
    writePrivateText(this.file, text, 0o600, { durable: true });
    this.list = list;
  }
  all() {
    return structuredClone(this.list);
  }
  of(projectId) {
    return this.all().filter((entry) => entry.projectId === projectId);
  }
  find(id) {
    const found = this.list.find((entry) => entry.id === id);
    return found ? structuredClone(found) : null;
  }
  insert(value) {
    const made = schedule(value, this.now());
    this.save([...this.list, made]);
    this.onChange(made.projectId);
    return structuredClone(made);
  }
  /** Saves `changes` onto the schedule as stored now; memory changes only with the file. */
  patch(id, changes) {
    const current = this.list.find((entry) => entry.id === id);
    if (!current) return null;
    const next = schedule({ ...current, ...changes }, this.now());
    this.save(this.list.map((entry) => (entry.id === id ? next : entry)));
    this.onChange(next.projectId);
    return structuredClone(next);
  }
  remove(id) {
    const current = this.find(id);
    if (!current) return;
    this.save(this.list.filter((entry) => entry.id !== id));
    this.onChange(current.projectId);
  }
  ownsProject(projectId) {
    return this.list.some((entry) => entry.projectId === projectId);
  }
  /** Moves every schedule along, also beyond the limit, so a merge loses none. */
  moveProject(fromId, toId) {
    if (fromId === toId || !this.ownsProject(fromId)) return;
    this.save(
      this.list.map((entry) =>
        entry.projectId === fromId ? { ...entry, projectId: toId } : entry,
      ),
    );
    this.onChange(fromId);
    this.onChange(toId);
  }
  removeProject(projectId) {
    if (!this.ownsProject(projectId)) return;
    this.save(this.list.filter((entry) => entry.projectId !== projectId));
    this.onChange(projectId);
  }
}
