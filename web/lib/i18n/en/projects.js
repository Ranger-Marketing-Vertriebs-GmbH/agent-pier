export const projectsHubCopy = {
  subtle: "Stored locally",
  title: "Projects",
  description:
    "From repository to your next session. Knowledge, AgentBus and runs per project.",
  addFolder: "Add folder",
  addMenu: "Add project",
  projectsCount: (count) => (count === 1 ? "1 project" : `${count} projects`),
  listLabel: "Projects",
  loading: "Loading projects …",
  partialError:
    "Not every project source could be loaded. The other projects stay available.",
  localOnly: "Local only",
  decisions: (count) =>
    count === 1 ? "1 decision required" : `${count} decisions required`,
  failedRuns: (count) => (count === 1 ? "1 run failed" : `${count} runs failed`),
  tokenMeta: (name) => `Token ${name}`,
  back: "All projects",
  tabsLabel: "Project sections",
  tabOverview: "Overview",
  tabKnowledge: "Knowledge",
  tabAgentBus: "AgentBus",
  tabRuns: "Runs",
  tabTickets: "Tickets",
  notFound: "Project not found",
  notFoundDescription:
    "This project no longer exists. Choose another project from the list.",
  runsUnavailable:
    "Runs belong to a project folder. Add the folder to start pipelines in it.",
};
export const projectOverviewCopy = {
  factsLabel: "Project details",
  remote: "Remote",
  branch: "Branch",
  tokenProfile: "Token profile",
  folder: "Folder",
  noToken: "None",
  sessions: (count) => `Sessions · ${count}`,
  noSessions: "No sessions in this project yet.",
  openSession: (name) => `Open session ${name}`,
  justNow: "just now",
};
export const projectDialogsCopy = {
  noToken: "No token",
  cloneContinues: "Cloning continues if you close this dialog.",
  addFolderDescription:
    "Registers an existing folder as a project for knowledge, AgentBus and runs.",
  olderEntryName: (name) => `${name} (older entry)`,
  mergeShowKnowledge: "Show its knowledge",
  mergeOlder: "Merge older entry",
  mergeOlderDescription: (name, date) =>
    `An older project entry “${name}” from ${date} belongs to this folder. Merging moves everything it holds into this project.`,
  mergeMoves: "What moves",
  mergeLoading: "Counting what moves …",
  mergeEntries: (count) => `Memory entries: ${count}`,
  mergeCapabilities: (count) => `Memory accesses of sessions: ${count}`,
  mergeSsh: (count) => `SSH keys and hosts: ${count}`,
  mergeArtifacts: (count) => `Artifacts: ${count}`,
  mergeVerification: (count) => `Verification steps: ${count}`,
  mergeArchived: (count) => `Archived memory entries: ${count}`,
  mergeSessions: (count) => `Sessions: ${count}`,
  mergeSessionsUnknown: "Sessions: unknown (a session record could not be read)",
  mergeWarning:
    "SSH access and the permissions of sessions that used the older entry move to the current folder. This cannot be undone.",
  mergeConfirm: "Merge",
};
export const projectApprovalsCopy = {
  tab: "Approvals",
  description:
    "Coding CLIs do these without asking you again. Remove an approval and the CLI asks next time. Some read-only commands, such as git status or npm test, never ask.",
  empty:
    'No remembered approvals yet. Choose "Always allow … in this project" or "… in this session" on an approval card.',
  projectTitle: "This project",
  sessionTitle: "Single sessions",
  session: (name) => `Session ${name}`,
  remove: (what) => `Remove approval for ${what}`,
  unregistered:
    "Approvals for a project belong to its folder. Add the folder to see them here.",
};
