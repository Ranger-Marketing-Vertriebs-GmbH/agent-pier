export const modsCopy = {
  // A page a mod offers in the app (/m/<id>/…).
  page: {
    notAvailableTitle: "This page is not available",
    notAvailable:
      "The mod is off, not running or no longer offers this page. The Mods page shows its state.",
    toMods: "Go to mods",
    failedTitle: "This page crashed",
    failed: (mod) =>
      `The page of the mod “${mod}” could not be shown. The app keeps running.`,
  },
  // The menu entry and the owner's page for the mods sessions write (/mods).
  title: "Mods",
  writeMod: "Write a mod",
  // Other words people type for Write a mod in the search.
  writeModWords: { create: "Create a mod", newMod: "New mod" },
  loading: "Loading mods …",
  backToList: "Mods",
  groups: { waiting: "Waiting for you", active: "Active", off: "Off" },
  notFound: "This mod does not exist any more.",
  // The page without mods: what a mod can be, with ideas that start a session.
  empty: {
    title: "What should AgentPier do for you?",
    text: "Describe it in a sentence. A session writes the mod, and you approve it before it runs.",
    examplesLabel: "Ideas",
    examples: {
      reminder: "Remind me of open reviews at 5 pm",
      quiet: "No “session finished” notifications after 10 pm",
      notes: "A page for my quick notes",
    },
    // Put into the new session's chat input; the owner sends it.
    draft: (idea) => `Write an AgentPier mod: ${idea}`,
  },
  switchedOff:
    "Mods are switched off on this computer (AGENTPIER_MODS=off). No mod runs, and sessions get no mod tools.",
  version: (version) => `Version ${version}`,
  status: {
    running: "Running",
    starting: "Starting",
    restarting: "Restarting",
    failed: "Failed",
    stopped: "Stopped",
    app: "Active in the app",
    pending: "Waiting for approval",
  },
  // Each permission in plain words; the technical name is shown beside it.
  permissions: {
    notify: "Send you notifications",
    "sessions.read": "List your sessions",
    "sessions.send": "Send a prompt to running sessions",
    "sessions.start": "Resume or start sessions and choose how freely they act",
    storage: "Store its own data",
    tools: "Offer its own tools to sessions",
    routes: "Answer requests from its own pages in AgentPier",
    live: "Push live updates to its own pages",
  },
  // Shown beside a permission or event that can cost money or change what reaches you.
  sensitive: "Sensitive",
  widening: {
    new: "New mod",
    permission: (label) => `New permission: ${label}`,
    tool: (name) => `New tool: ${name}`,
    webNew: "New: a part that runs in your browser",
    hook: (label) => `New: “${label}”`,
  },
  // What a mod reacts to: each event in plain words, with what the mod gets or may do.
  hooks: {
    points: {
      "session.turnFinished": {
        label: "A session finishes a turn",
        sub: "Is told which session, its CLI, its project and its name.",
      },
      "run.finished": {
        label: "A pipeline run ends",
        sub: "Is told the run, its project, its pipeline and how it ended.",
      },
      "notification.beforeSend": {
        label: "An informational notification is about to be sent",
        sub: "Reads the text of informational notifications and can change or suppress them. Approval requests and warnings always reach you.",
      },
    },
    needsUpdate: (written, offered) =>
      `Written for version ${written} of this event; this AgentPier has version ${offered}. The mod needs an update.`,
  },
  // Shown on every page of the app while mods are off in this browser tab.
  banner: {
    message: "Mods are off in this tab.",
    turnOn: "Turn mods on",
  },
  // Above a part of the app (the chat input) while a mod's override of it is skipped
  // because it was written for another version of the part.
  partNotice: {
    needsUpdate: (mod, part) => `“${mod}” needs an update for ${part}.`,
    open: "Open mods",
  },
  files: { added: "Added", changed: "Changed", removed: "Removed" },
  detail: {
    requestNew: "This mod waits for your approval before it can run.",
    requestChange: "A change to this mod waits for your approval.",
    review: "Review request",
    enabled: "Enabled",
    enabledSub: "Runs the mod’s server part and loads its part in the app.",
    enabledSubWebOnly: "Loads the mod’s part in the app. It has no server part to run.",
    by: (author) => `by ${author}`,
    tabs: "Mod sections",
    overview: "Overview",
    mayDo: "What this mod may do",
    latest: "Latest",
    openLog: "Open log",
    settings: "Settings",
    appliesTo: "Applies to",
    allClis: "All CLIs",
    allClisSub:
      "Sessions of every coding CLI may use the mod’s tools, and the mod is told about their turns and notifications.",
    projects: "Projects",
    allProjects: "All projects",
    allProjectsSub:
      "Sessions in every project may use the mod’s tools, and the mod is told about their turns, runs and notifications.",
    noProjectsYet: "No projects yet.",
    unknownProject: "Removed project",
    noPermissions: "Nothing beyond its own tools and pages.",
    tools: "Tools",
    noTools: "No tools.",
    toolsReload:
      "New sessions get these tools; a running session gets them after Reload & resume.",
    developmentMode: "Development mode",
    developmentHint:
      "While this is on, a session that writes mods may publish changes to this mod without a new approval: its code and the rest of its manifest, such as tool descriptions, input schemas and the CLIs it applies to. New permissions, new tools and new events it reacts to always need your approval.",
    startLimit: "Session starts per hour",
    startLimitSub: "From 1 to 60.",
    order: "Order",
    orderSub: "Mods with a lower number come first.",
    log: "Log",
    logSub: "The last 200 lines from the mod and from AgentPier about it.",
    logEmpty: "No log lines yet.",
    logSource: "AgentPier",
    logLoading: "Loading the log …",
    refresh: "Refresh",
    actions: "Actions",
    rollback: "Roll back",
    rollbackSub: "Returns to the version you approved before.",
    rollbackTitle: (name) => `Roll back “${name}”?`,
    rollbackBody: "The mod returns to the version you approved before this one.",
    remove: "Delete",
    removeSub: "Removes the mod and stops it.",
    removeTitle: (name) => `Delete mod “${name}”?`,
    removeBody: "The mod is removed and stops at once. This cannot be undone.",
    deleteData: "Also delete this mod’s data",
    // The web part of a mod, read from this browser tab's own state.
    app: {
      title: "In the app",
      sub: "The part of this mod that runs in your browser.",
      loaded: "Loaded",
      off: "Not loaded: mods are off in this tab",
      disabled: "Not loaded: the mod is off",
      failed: "Failed",
      failure: (where, message) => `${where}: ${message}`,
      nothing: "Nothing registered.",
      kinds: {
        route: "Pages",
        menu: "Menu entries",
        search: "Search entries",
        command: "Commands",
        area: "Areas",
        token: "Tokens",
        icon: "Icons",
        message: "Texts",
      },
      partNames: { "chat.composer": "the chat input" },
      partMode: {
        replace: (part) => `Replaces ${part}`,
        wrap: (part) => `Extends ${part}`,
      },
      partVersion: (written, offered) =>
        `Written for version ${written} of this part; this AgentPier has version ${offered}. The mod needs an update.`,
      partConflictOwn: "Not shown where a later replacement by this mod applies.",
      partConflict: (name) => `Not shown where “${name}” replaces the same part.`,
    },
  },
  approval: {
    titleNew: (name) => `Approve mod “${name}”?`,
    titleChange: (name) => `Approve the change to “${name}”?`,
    whatIsNew: "What is new",
    nothingNew: "No new permission, tool or event.",
    files: "Changed files",
    noFiles: "No file changed.",
    modSays: "The mod says:",
    noDescription: "The mod does not describe itself.",
    newMark: "New",
    tools: "Tools",
    noTools: "No tools.",
    statementProcess:
      "The server part of a mod runs as a program under your user account. It can read files and use the network like any program you start.",
    statementLimits:
      "The permissions above only limit what the mod may ask AgentPier to do.",
    statementWeb:
      "The web part of this mod runs in your browser inside AgentPier. It can see and do there whatever you can.",
    statementCost:
      "This mod may start sessions, and sessions cost money. You set the limit per hour.",
    approve: "Approve",
    approveEnable: "Approve and turn on",
    approveOnly: "Approve only",
    enableFailed: (message) =>
      `The mod is approved, but it could not be turned on: ${message} Try the Enabled switch again.`,
    newVersion:
      "The session has submitted a new version meanwhile. Review the request again.",
    reviewNew: "Review new version",
    goneTitle: "Request closed",
    gone: "This request is no longer open.",
    close: "Close",
    reject: "Reject",
    changed:
      "The request changed while you were reading it. Review the new request before you approve it.",
  },
  // Mods › Documentation (/mods/docs): the guides themselves stay English.
  docs: {
    entry: "Documentation",
    title: "Documentation",
    backToMods: "Mods",
    backToList: "Documentation",
    forYou: "For you",
    ownerTitle: "How mods work",
    unavailable: "This documentation is not available in this installation.",
    forAuthors: "For mod authors",
    loading: "Loading the documentation …",
    notFound: "This document does not exist.",
    copy: "Copy chapter",
    aboutEvents: "About events",
    aboutParts: "About parts",
    searchWords: { guide: "Mod guide" },
  },
  // Words people type for the page; not old names.
  searchWords: {
    plugins: "Plugins",
    agentpierMods: "AgentPier mods",
    extensions: "Extensions for AgentPier",
  },
};
