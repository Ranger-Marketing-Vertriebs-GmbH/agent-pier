// Check-ins and routines that commit into a chat follow that chat across an owner's
// `/reset` or `/new`: OpenClaw lets automations follow the chat itself
// (openclaw#199512). OpenClaw 2026.11.3 did not, and AgentPier re-created such a job
// there: the same fields, a new id. No supported runtime needs that any more; what
// stays are the reads of bindings re-created then. The binding kept its id and its
// earlier job ids stay its own (`previousNativeIds`), so the run history goes on,
// and a re-creation recorded on the binding (`rebind`) that a lost Gateway left half
// done is finished by the next sync.

const kinds = new Set(["heartbeat", "routine"]);
const keptIds = 8;

/** Whether `jobId` is the binding's job, now or before a re-creation. */
export const ownsRun = (binding, jobId) =>
  typeof jobId === "string" &&
  (binding.nativeId === jobId || (binding.previousNativeIds ?? []).includes(jobId));

/**
 * Finishes a re-creation recorded on the binding: removes the old job if it is still
 * listed, adds the new one unless a listing shows it already (by its marker; one
 * without a marker is always added). `jobs` are the agent's routines as just read.
 * Returns the new routine, or null with none pending.
 */
export async function finishRebind(reminders, agent, binding, jobs) {
  const pending = binding.rebind;
  if (!pending) return null;
  const scheduler = reminders.scheduler(agent);
  const { marker } = pending.routine;
  let next = marker && jobs.find((j) => j.marker === marker && j.id !== pending.from);
  if (!next) {
    if (jobs.some((j) => j.id === pending.from))
      await scheduler.remove({ id: pending.from });
    next = await scheduler.add({ routine: pending.routine });
    if (!next?.id) throw Error("The re-created job has no id.");
  }
  const earlier = (binding.previousNativeIds ?? []).filter((i) => i !== pending.from);
  reminders.bindings.patch(binding.id, {
    nativeId: next.id,
    previousNativeIds: [pending.from, ...earlier].slice(0, keptIds),
    rebind: null,
    reboundAt: Date.now(),
  });
  return next;
}

/** Finishes every re-creation of the agent's bindings that is still pending. */
export async function finishRebinds(reminders, agent, jobs) {
  for (const binding of reminders.bindings.list(agent.id))
    if (binding.rebind && kinds.has(binding.kind))
      await finishRebind(reminders, agent, binding, jobs).catch(() => {});
}

/** The binding's recent runs, its earlier jobs' included, newest first. */
export async function bindingRuns(scheduler, binding, limit = 20) {
  const ids = [binding.nativeId, ...(binding.previousNativeIds ?? [])].filter(Boolean);
  const pages = await Promise.all(
    ids.map((id, n) =>
      scheduler.runs({ id, limit }).catch((error) => {
        // Earlier jobs are history only; the current job's read must succeed.
        if (n === 0) throw error;
        return { entries: [] };
      }),
    ),
  );
  return pages
    .flatMap((page) => page.entries || [])
    .sort((a, b) => (b.runAtMs ?? 0) - (a.runAtMs ?? 0))
    .slice(0, limit);
}
