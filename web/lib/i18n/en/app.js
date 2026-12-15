export const appCopy = {
  appAriaLabel: "Close navigation",
  pageDescription: "This link is unavailable.",
  returnToOverview: "Back to overview",
  workspaceLoading: "Loading workspace …",
};
export const appDialogsCopy = {
  keychainRetention: " CLI-managed keychain entries may be retained.",
  titleStop: "Stop session?",
  titleRemove: "Remove session?",
  titleRemoveTool: (name) => `Remove ${name}?`,
  confirmCopyRemoveTool: (name) =>
    `${name} is deleted from this computer. Agents then use another installed browser once the agent service restarts. While the agents use it, stop the agent service first.`,
  titleDeleteAccount: "Delete account?",
  buttonLogin: "Open sign-in terminal",
  renamedSessionLabel: "New name",
  confirmCopyStop: (value1) =>
    `“${value1}” and its running process will be stopped. The existing terminal output will remain readable.`,
  confirmCopyRemove: (value1) =>
    `“${value1}” and its saved terminal output and unpinned artifacts will be permanently removed. Pinned artifacts remain available.`,
  confirmCopyDeleteAccount: (value1, value2) =>
    `The profile “${value1}” and its local files will be deleted.${value2}`,
  confirmCopyLogin: (value1) =>
    `Native sign-in for “${value1}” will open in a separate session. Follow your tool’s instructions there.`,
};
export const mobileHeaderCopy = {
  iconButtonAriaLabel: "Open navigation",
  mobileBrand: "AgentPier",
};
export const sidebarCopy = {
  newLabel: "New",
  newSessionItem: "Session",
  newAgentItem: "Agent",
  brandAriaLabel: "AgentPier home",
  brandLabel: "AgentPier",
  // The badge beside the brand: how this AgentPier is reached (access-mode.js).
  badges: { local: "LOCAL", tailscale: "TAILNET", network: "NETWORK" },
  ariaLabel: "Main navigation",
  collapseSidebar: "Collapse navigation",
  expandSidebar: "Expand navigation",
  projectsNavigation: "Projects",
  sidebarEmptyDescription: "Room for your next idea.",
  sidebarEmptyLabel: "Your sessions will appear here.",
  hostStatusLabel: "Local workspace",
  serviceConnecting: "Connecting",
  localHostDescription: "On your computer",
  remoteLink: "Open remotely",
  menu: "Menu",
  closeMenu: "Close menu",
  // The search button names the platform's shortcut (search-shortcut.js).
  search: { mac: "Search (⌘K)", other: "Search (Ctrl+K)" },
  searchRow: "Search",
  workGroup: "Work",
  setupGroup: "Set up",
  modsGroup: "Mods",
  activePipelines: "Active pipelines",
  manageAgents: "Manage all agents",
  clisAndExtensions: "CLIs and extensions",
  hints: {
    decisions: (count) => (count === 1 ? "1 decision" : `${count} decisions`),
    failed: (count) => `${count} failed`,
    running: (count) => `${count} running`,
    agentsOff: "off",
    agentsStopped: "Service stopped",
    agentsUpdate: "Update ready",
    cliUpdates: (count) => (count === 1 ? "1 update" : `${count} updates`),
    problems: (count) => (count === 1 ? "1 problem" : `${count} problems`),
    appUpdate: "Update available",
    takeovers: (count) =>
      count === 1 ? "1 takeover request" : `${count} takeover requests`,
  },
};
export const sidebarGroupCopy = {
  activeTerminalLabel: "Terminal active",
  labelsUnknown: "Activity unknown",
};
export const useWorkspaceNavigationCopy = {
  pageNotFound: "Page not found",
  sessionNotFound: "Session not found",
  profileNotFound: "Profile not found",
};
export const useWorkspaceStateCopy = {
  serviceConnectionError: (value1) => `Connection to the local service failed: ${value1}`,
};
export const appRecoveryCopy = {
  title: "View unavailable",
  description: "The app could not load this view. Please reload it.",
  reload: "Reload view",
  reloadWithoutMods: "Reload without mods",
  updateTitle: "A new version is available",
  updateDescription: "AgentPier was updated. Reload to continue with the new version.",
};
export const updateNoticeCopy = {
  message: "New version available",
  reload: "Reload",
  dismiss: "Dismiss",
};
