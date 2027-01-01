// Ticket sequences in a project's Tickets tab: the queue with its states, the reasons
// a ticket waits for the owner (one per PARK_REASONS entry) and the owner actions.
export const ticketQueueCopy = {
  title: "Queue",
  states: {
    waiting: "Waiting",
    running: "Running",
    "awaiting-merge": "Waits for merge",
    "needs-owner": "Needs you",
    done: "Done",
  },
  reasons: {
    githubRequired: "GitHub access is missing or was refused.",
    sourceUnavailable: "The ticket source is no longer connected.",
    ticketUnavailable: "The ticket could not be found.",
    authorNotAllowed: "The issue is not by an account the label rule was limited to.",
    startFailed: "The ticket could not be started.",
    startInterrupted: "AgentPier restarted while starting this ticket.",
    taskNotDelivered: "The task did not reach the session.",
    sessionEnded: "The session ended without a pull request.",
    runFailed: "The pipeline run failed.",
    noPullRequest:
      "No pull request: the work ended, stayed quiet for 30 minutes or ran for 6 hours.",
    prClosed: "The pull request was closed without merging.",
    mergeDisarmed: "Auto-merge or the merge queue was turned off on GitHub.",
    armRefused: "GitHub refused auto-merge or the merge queue.",
    mergeRefused: "GitHub refused the merge.",
    checksUnreadable:
      "The GitHub token may not read this pull request's checks. Merge it yourself, or give the token read access to commit statuses.",
    idle: "The pull request stayed red for 30 minutes.",
    failedRounds: "Checks failed three times.",
    forgeUnreachable: "GitHub could not be reached for 30 minutes.",
    repairUnconfigured: "No coding session settings for the repair session.",
    repairFailed: "The repair session could not start.",
    stepTimedOut:
      "Starting the session or sending it a message took longer than 2 minutes.",
    other: "AgentPier needs your decision.",
  },
  pullRequest: (number) => `Pull request #${number}`,
  rowActions: (key) => `Queue actions for ${key}`,
  retry: "Retry",
  markDone: "Mark done",
  remove: "Remove from queue",
  openSession: "Open session",
  openRepairSession: "Open repair session",
  openRun: "Open run",
  openPullRequest: "Open pull request",
  doneTitle: (key) => `Mark ${key} as done?`,
  doneBody:
    "The sequence moves on to the next ticket. Nothing is written to the ticket in GitHub or Plane.",
  removeTitle: (key) => `Remove ${key} from the queue?`,
  removeBody:
    "The ticket leaves the sequence. Its session, run, pull request and tracker entry stay; AgentPier no longer watches them.",
  unreadableBody: (number) =>
    `GitHub could not be read, so AgentPier cannot turn off auto-merge or the merge queue for pull request #${number}. It may still merge. Go on anyway and check the pull request on GitHub.`,
  confirmAnyway: "Go on anyway",
  prUnchecked: (number) =>
    `Check pull request #${number} on GitHub: auto-merge or the merge queue may still be on.`,
  removedUnchecked: (key, number) =>
    `${key} was removed. Check pull request #${number} on GitHub: auto-merge or the merge queue may still be on.`,
  doneWriteBackFailed: (message) => `Merged, but not marked done: ${message}`,
};

// Selecting tickets in the list and the dialog that starts them as a sequence.
export const ticketSequenceStartCopy = {
  select: "Select tickets",
  selectTicket: (key) => `Select ${key}`,
  startSelected: (count) => `Start as sequence (${count})`,
  deselected: (keys) => `No longer in the list, so no longer selected: ${keys}.`,
  title: (count) =>
    count === 1 ? "Start 1 ticket as a sequence" : `Start ${count} tickets as a sequence`,
  order: (keys) => `AgentPier works through them one at a time, in this order: ${keys}.`,
  runAs: "Run as",
  session: "Session",
  pipeline: "Pipeline run",
  pipelineLabel: "Pipeline",
  searchPipelines: "Search pipelines",
  choosePipeline: "Choose a pipeline",
  noPipelines: "There are no pipelines yet.",
  repair: "Repair session",
  repairHint: "Starts when checks fail or changes are requested.",
  repairDefaults: "Prefilled from the newest coding session in this project.",
  allowMerge: "Allow merge",
  allowMergeHint:
    "AgentPier merges each pull request through auto-merge or the merge queue, or itself once required checks pass. Never past failing checks or requested changes.",
  start: "Start sequence",
};
