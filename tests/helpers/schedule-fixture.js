// Pipeline schedules over the real run queue and the synthetic engine of
// pipeline-engine.js, on a clock the test sets. Never a real session or repository.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fixture } from "./pipeline-engine.js";
import { RunQueue } from "../../server/features/pipelines/run-queue.js";
import { PipelineSchedules } from "../../server/features/pipelines/run-schedules.js";
import { problem } from "../../server/lib/storage.js";

/** A local time as a timestamp: local(2027, 1, 4, 7) is 4 January 2027, 07:00. */
export const local = (year, month, day, hour = 0, minute = 0, second = 0) =>
  new Date(year, month - 1, day, hour, minute, second).getTime();
export const daily = (time = "07:00") => ({ repeat: "daily", time });
/** A paused schedule as ScheduleStore#insert takes it, for tests that only move it. */
export const storedSchedule = (projectId, extra = {}) => ({
  id: randomUUID(),
  projectId,
  pipelineId: "pipeline",
  pipelineName: "Release check",
  task: "Check the releases",
  when: daily(),
  paused: true,
  ...extra,
});

export function scheduleFixture(t, { now = local(2027, 1, 4, 6), gate = false } = {}) {
  let queue, schedules;
  const f = fixture(t, { gate, options: { onChange: (run) => changed(run) } });
  const changed = (run) => {
    queue?.changed();
    schedules?.runChanged(run.id);
  };
  const clock = { now };
  const known = new Set(["project"]);
  const settings = { limit: 1, countParked: false };
  const notices = [],
    signals = [],
    errors = [];
  const state = { name: "Release check", broken: null, baseBranch: "main" };
  f.definitions.getQueueSettings = () => settings;
  f.definitions.getPipeline = () => ({ id: "definition", name: state.name });
  const { snapshot } = f.definitions;
  f.definitions.snapshot = (id) => {
    if (state.broken) throw state.broken;
    return snapshot(id);
  };
  const projects = (id) => {
    if (!known.has(id)) throw problem("Project not found", 404);
    return { id, cwd: f.dir };
  };
  const build = () => {
    queue = new RunQueue({
      dataDir: f.dir,
      engine: f.engine,
      definitions: f.definitions,
      projects,
      onChange: (projectId) => schedules?.queueChanged(projectId),
      pollIntervalMs: 0,
    });
    schedules = new PipelineSchedules({
      dataDir: f.dir,
      queue,
      engine: f.engine,
      definitions: f.definitions,
      projects,
      baseBranch: async () => state.baseBranch,
      notifications: () => ({ notify: async (notice) => notices.push(notice) }),
      onChange: (projectId) => signals.push(projectId),
      onError: (error) => errors.push(error),
      now: () => clock.now,
      intervalMs: 0,
    });
  };
  build();
  t.after(() => {
    schedules.close();
    return queue.close();
  });
  return {
    f,
    clock,
    known,
    settings,
    state,
    notices,
    signals,
    errors,
    file: path.join(f.dir, "pipeline-schedules.json"),
    saved: () => JSON.parse(fs.readFileSync(path.join(f.dir, "pipeline-schedules.json"))),
    get queue() {
      return queue;
    },
    get schedules() {
      return schedules;
    },
    create: (input = {}) =>
      schedules.create("project", {
        pipelineId: "definition",
        task: "Check the releases",
        when: daily(),
        ...input,
      }),
    row: (id) => schedules.view("project").schedules.find((row) => row.id === id),
    items: () => queue.view("project").items,
    /** Sets the clock, runs one pass and lets the queue settle. */
    async at(time) {
      clock.now = time;
      await schedules.run();
      await queue.idle();
    },
    /** AgentPier stops and starts again at `time`; `before` runs while it is down. */
    async restart(time, before = () => {}) {
      schedules.close();
      await queue.close();
      queue = schedules = null;
      await before();
      clock.now = time;
      build();
      queue.recover();
      for (const id of known) schedules.queueChanged(id);
      await schedules.run();
      await queue.idle();
    },
  };
}
