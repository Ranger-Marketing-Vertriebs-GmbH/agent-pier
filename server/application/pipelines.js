import { PipelineDefinitions } from "../features/pipelines/pipeline-definitions.js";
import { PipelineEngine } from "../features/pipelines/pipeline-engine.js";
import { NativePipelineDriver } from "../features/pipelines/native-driver.js";
import { PipelineWorkspace } from "../features/pipelines/workspace-manager.js";
import { RunQueue } from "../features/pipelines/run-queue.js";
import { PipelineSchedules } from "../features/pipelines/run-schedules.js";
import { RunCounts } from "../features/pipelines/run-counts.js";
import {
  pipelineListsChanged,
  pipelineQueueChanged,
  pipelineRunChanged,
  pipelineSchedulesChanged,
} from "../features/pipelines/live-topics.js";
import { agentRunChanged } from "../features/assistants/live-topics.js";
import { remoteDefaultBranch } from "../features/tickets/ticket-worktree.js";

export async function createPipelineServices(services) {
  const { config, accounts, sessions, chat, github, tools, memory, launch } = services;
  const pipelineDefinitions = new PipelineDefinitions({
    dataDir: config.dataDir,
    accounts,
    defaultAccountIds: () => services.preferences?.get().defaultAccountIds || {},
  });
  const pipelineDriver = new NativePipelineDriver({
    dataDir: config.dataDir,
    accounts,
    sessions,
    chat,
    lifecycle: { launch },
  });
  const pipelineWorkspace = new PipelineWorkspace({
    dataDir: config.dataDir,
    github,
    accounts,
    tools,
    memory,
    sessions,
  });
  const pipelineRunCounts = new RunCounts();
  const pipelines = new PipelineEngine({
    dataDir: config.dataDir,
    definitions: pipelineDefinitions,
    driver: pipelineDriver,
    workspace: pipelineWorkspace,
    mutationBarrier: services.mutationBarrier,
    audit: services.audit,
    reviewComments: services.reviewComments,
    // Bound late: the ticket sequences exist only after the pipelines.
    sequenceWatch: (id) => services.ticketSequences?.watchesRun(id) === true,
    ...config.pipelines,
    hostPort: config.port,
    onChange: (run) => {
      services.operationsEvents?.pipeline(run);
      services.inbox?.changed();
      pipelineRunChanged(services.live, pipelineQueue, run);
      pipelineSchedules?.runChanged(run.id);
      // An agent's coding action shows its run (live-topics.js).
      agentRunChanged(services, run.id);
      const before = pipelineRunCounts.observe(run);
      pipelineListsChanged(services.live, before, run, pipelineRunCounts.listed(run.id));
      // A run that finished or parked may free a slot of its project's queue.
      pipelineQueue?.changed();
      // A ticket sequence whose head waits for this run steps at once.
      services.ticketSequences?.runChanged(run);
    },
    // A deleted run leaves the store without a save: its topic, the queue item that
    // started it, the counts and the lists that showed it still learn it.
    onRemove: (id) => {
      pipelineRunChanged(services.live, pipelineQueue, { id });
      pipelineSchedules?.runChanged(id);
      agentRunChanged(services, id);
      pipelineListsChanged(services.live, pipelineRunCounts.forget(id), null);
      services.ticketSequences?.runChanged({ id });
      services.reviewComments?.discardQuietly({ kind: "run", id });
    },
  });
  pipelines.startGuard = (cwd) => services.deletionGuard?.refuse(cwd);
  let pipelineQueue, pipelineSchedules;
  try {
    // The one full scan; every later save and delete updates the counts.
    pipelineRunCounts.rebuild(pipelines.store.all());
    await pipelines.recover();
    pipelineQueue = new RunQueue({
      dataDir: config.dataDir,
      engine: pipelines,
      definitions: pipelineDefinitions,
      projects: (id) => services.memory.project(id),
      projectMoved: (id) => services.memory.reboundTo(id),
      audit: services.audit,
      onChange: (projectId) => {
        pipelineQueueChanged(services.live, projectId);
        pipelineSchedules?.queueChanged(projectId);
      },
      onError: (error) =>
        console.error(
          `AgentPier could not start a queued pipeline run: ${error?.code || error?.message || "unknown error"}`,
        ),
    });
    pipelineQueue.startGuard = (projectId) =>
      services.deletionGuard?.refuseProject(projectId);
    await pipelineQueue.recover();
    pipelineSchedules = new PipelineSchedules({
      dataDir: config.dataDir,
      queue: pipelineQueue,
      engine: pipelines,
      definitions: pipelineDefinitions,
      projects: (id) => services.memory.project(id),
      // A run starts from the default branch as `origin` has it at its start, not
      // from whatever the project's checkout has open.
      baseBranch: (project) => remoteDefaultBranch(project.cwd),
      notifications: () => services.notifications,
      onChange: (projectId) => pipelineSchedulesChanged(services.live, projectId),
      onError: (error) =>
        console.error(
          `AgentPier could not handle a pipeline schedule: ${error?.code || error?.message || "unknown error"}`,
        ),
      log: (line) => console.error(`AgentPier ${line}`),
      ...config.pipelineSchedules,
    });
  } catch (error) {
    await pipelineQueue?.close();
    await pipelines.close();
    throw error;
  }
  Object.assign(services.projectRebind, {
    definitions: pipelineDefinitions,
    runQueue: pipelineQueue,
    schedules: pipelineSchedules.store,
  });
  return {
    pipelineDefinitions,
    pipelineDriver,
    pipelineWorkspace,
    pipelines,
    pipelineQueue,
    pipelineSchedules,
    pipelineRunCounts,
  };
}
