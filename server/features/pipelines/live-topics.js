// The live pipeline topics. `pipeline.run:<id>` is a run, the value
// GET /api/pipeline-runs/:id answers; a run that does not exist (any more) answers
// `{ run: null }`. `pipeline.queue:<projectId>` is a project's run queue, the value
// GET /api/pipeline-queue/:projectId answers. The engine's onChange (every saved run),
// a deleted run and the queue's onChange (items added, moved, retried, removed,
// claimed, started or failed, and its settings) signal them through
// pipelineRunChanged and pipelineQueueChanged; the topics follow nothing themselves.
// `pipeline.schedules:<projectId>` is a project's schedules with their last runs, the
// value GET /api/pipeline-schedules/:projectId answers; every saved change of a schedule
// and every change of its project's queue or of its run signals it (run-schedules.js).
// Owner only.

import { RUN_STATUSES } from "./run-counts.js";

// Run and project ids share one form (run-store.js runId, memory identifier()).
const ID = "[A-Za-z0-9][A-Za-z0-9_-]{0,99}";
export const PIPELINE_PARAM = new RegExp(`^${ID}$`);

const owner = (principal) => principal?.role === "owner";

/**
 * Signals the topic of `run` on `hub` (services.live, absent until it exists) and the
 * queue that shows it: a started item shows its run's status. `queue` is the run
 * queue, absent while it starts.
 */
export function pipelineRunChanged(hub, queue, run) {
  if (!hub || typeof run?.id !== "string") return;
  hub.invalidate("pipeline.run", run.id);
  // Looking up the item costs a read; only do it while a queue is watched.
  if (!hub.named("pipeline.queue").length) return;
  let projectId = run.projectId;
  try {
    projectId = queue?.find(run.id)?.projectId ?? projectId;
  } catch {
    // A closed queue store knows no item; the run's own project still applies.
  }
  if (typeof projectId === "string") hub.invalidate("pipeline.queue", projectId);
}

/** Signals the queue topic of `projectId` on `hub`. */
export function pipelineQueueChanged(hub, projectId) {
  if (typeof projectId === "string") hub?.invalidate("pipeline.queue", projectId);
}

// A run carries every stage's profile snapshot and verdict and every attempt with its
// verdict. A six-stage run with some loops measures 300-500 KiB, ten stages with 80
// attempts about 900 KiB, so runs up to 1 MiB are pushed. The log has no bound, so a
// larger run is sent as `stale` and read over REST once per change.
export const RUN_MAX_BYTES = 1024 * 1024;

/** The `pipeline.run` topic definition for LiveHub#define. */
export function pipelineRunTopic(services) {
  return {
    name: "pipeline.run",
    mode: "state",
    maxBytes: RUN_MAX_BYTES,
    param: PIPELINE_PARAM,
    authorize: owner,
    scopeKey: () => "owner",
    read(_principal, id) {
      try {
        return { run: services.pipelines.get(id) };
      } catch (error) {
        // A deleted or unknown run is a value, not a failure to read again.
        if (error?.status === 404) return { run: null };
        throw error;
      }
    },
  };
}

/** The `pipeline.queue` topic definition for LiveHub#define. */
export function pipelineQueueTopic(services) {
  return {
    name: "pipeline.queue",
    mode: "state",
    param: PIPELINE_PARAM,
    authorize: owner,
    scopeKey: () => "owner",
    read: (_principal, projectId) => services.pipelineQueue.view(projectId),
  };
}

/** The `pipeline.schedules` topic definition for LiveHub#define. */
export function pipelineSchedulesTopic(services) {
  return {
    name: "pipeline.schedules",
    mode: "state",
    // 20 schedules with task texts of up to 64 KiB.
    maxBytes: RUN_MAX_BYTES,
    param: PIPELINE_PARAM,
    authorize: owner,
    scopeKey: () => "owner",
    read: (_principal, projectId) => services.pipelineSchedules.view(projectId),
  };
}

/** Signals the schedules topic of `projectId` on `hub`. */
export function pipelineSchedulesChanged(hub, projectId) {
  hub?.invalidate("pipeline.schedules", projectId);
}

// The run lists and counts. `pipeline.counts[:<projectId>]` is the count of each
// status, the value GET /api/pipeline-run-counts[?projectId=] answers.
// `pipeline.runs:<projectId|*>:<status|*>` is page 1 of the run list, the value
// GET /api/pipeline-runs?page=1&view=list answers with those filters (`*`: none):
// slim list views, well within the default frame limit.
// `pipeline.runs.changed[:<projectId>]` sends `changed` on any run change (of that
// project): later pages refetch once. pipelineListsChanged signals all three from the
// engine's onChange and from deletes, only where the changed run is or was listed.
export const RUN_LIST_PARAM = new RegExp(
  `^(?:\\*|${ID}):(?:\\*|${RUN_STATUSES.join("|")})$`,
);

const listFilter = (param) => {
  const split = param.indexOf(":");
  const projectId = param.slice(0, split),
    status = param.slice(split + 1);
  return {
    projectId: projectId === "*" ? undefined : projectId,
    status: status === "*" ? undefined : status,
  };
};

/**
 * Signals the counts and lists that show a run which was counted as `before`
 * ({projectId, status, listed} or null: new) and is now `after` (the run, or null:
 * deleted). `listed` is the digest of the run's list view (`afterListed` for the
 * run now): a save that changes no listed field (an execution log entry) wakes no
 * list, and one that keeps the project and status changes no count.
 */
export function pipelineListsChanged(hub, before, after, afterListed) {
  if (!hub) return;
  const places = [before, after].filter(Boolean);
  if (!places.length) return;
  const placed = before && after && before.projectId === (after.projectId ?? null);
  const counted = placed && before.status === after.status;
  if (counted && before.listed === afterListed) return;
  const projects = new Set(places.map((place) => place.projectId).filter(Boolean));
  const statuses = new Set(places.map((place) => place.status));
  if (statuses.has("running") || statuses.has("awaiting-human"))
    hub.invalidate("pipeline.active");
  const ofProject = (param) => param === undefined || projects.has(param);
  if (!counted) hub.invalidateWhere("pipeline.counts", ofProject);
  hub.invalidateWhere("pipeline.runs.changed", ofProject);
  hub.invalidateWhere("pipeline.runs", (param) => {
    const { projectId, status } = listFilter(param);
    return (!projectId || projects.has(projectId)) && (!status || statuses.has(status));
  });
}

/**
 * The counts and the total (every status) of all runs or of `projectId`: the value of
 * `pipeline.counts` and GET /api/pipeline-run-counts.
 */
export const runCountsView = (counts, projectId) => ({
  counts: counts.counts(projectId),
  total: counts.total(projectId),
});

/** The `pipeline.counts` topic definition for LiveHub#define. */
export function pipelineCountsTopic(services) {
  return {
    name: "pipeline.counts",
    mode: "state",
    param: PIPELINE_PARAM,
    paramOptional: true,
    authorize: owner,
    scopeKey: () => "owner",
    read: (_principal, projectId) => runCountsView(services.pipelineRunCounts, projectId),
  };
}

/** All active runs across projects, with the owner's decisions first. */
export function pipelineActiveTopic(services) {
  return {
    name: "pipeline.active",
    mode: "state",
    authorize: owner,
    scopeKey: () => "owner",
    read: () => services.pipelines.store.activeRuns(),
  };
}

/** The `pipeline.runs` topic definition for LiveHub#define. */
export function pipelineRunsTopic(services) {
  return {
    name: "pipeline.runs",
    mode: "state",
    param: RUN_LIST_PARAM,
    authorize: owner,
    scopeKey: () => "owner",
    read: (_principal, param) =>
      services.pipelines.list({ page: 1, view: "list", ...listFilter(param) }),
  };
}

/** The `pipeline.runs.changed` signal topic definition for LiveHub#define. */
export function pipelineRunsChangedTopic() {
  return {
    name: "pipeline.runs.changed",
    mode: "signal",
    param: PIPELINE_PARAM,
    paramOptional: true,
    authorize: owner,
    scopeKey: () => "owner",
  };
}
