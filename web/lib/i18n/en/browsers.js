export const browsersCopy = {
  // The menu entry and the page with the owner's browsers for coding sessions.
  area: "Browsers",
  singular: "Browser",
  intro:
    "Browsers your coding sessions can use to open web pages, click, type and sign in. Each has its own profile, so sign-ins stay apart, and one session at a time uses it. Take one over to sign in or solve a check yourself.",
  loading: "Loading browsers …",
  newBrowser: "New browser",
  empty: "No browsers yet. Add one with New browser.",
  choose: "Choose a browser to see what it is used for.",
  backToList: "Browsers",
  status: {
    running: "Running",
    stopped: "Stopped",
    held: "Taken over by you",
    inUse: (name) => `In use by “${name}”`,
    inUseUnnamed: "In use by a session",
    requests: (count) =>
      count === 1 ? "1 takeover request" : `${count} takeover requests`,
  },
  form: {
    createTitle: "New browser",
    editTitle: (name) => `Edit “${name}”`,
    name: "Name",
    namePlaceholder: "Shop testing",
    nameHint: "Up to 60 characters, unique on this computer.",
    headless: "Headless",
    headlessSub:
      "Runs without a window on this computer. The live view works either way. Applies from the next start.",
    privateNetworks: "Allow private networks",
    privateNetworksSub:
      "Lets the browser open addresses in your local network, on this computer and cloud metadata addresses. Off by default.",
    projects: "Projects",
    projectType: "Project",
    projectsEmpty: "There are no projects yet.",
    projectsHint:
      "Sessions you start in these projects can use the browser without assigning it. Sessions started by agents or Autopilot need an assignment of their own.",
    projectsLoading: "Loading projects …",
    create: "Create browser",
    save: "Save",
  },
  detail: {
    settings: "Settings",
    edit: "Edit",
    on: "On",
    off: "Off",
    projects: "Projects",
    noProjects: "No project",
    unknownProject: "Unknown project",
    usedBy: "Used by",
    nobody: "No running session may use this browser right now.",
    viaProject: "Project managed",
    viaSession: "Assigned to the session",
    holds: "Uses it now",
    requests: "Takeover requests",
    requestFrom: (name) => `“${name}” asks you to take over`,
    requestUnnamed: "A session asks you to take over",
    dismiss: "Dismiss requests",
    actions: "Actions",
    liveView: "Open live view",
    liveViewSub: "Watch the browser and take it over.",
    start: "Start browser",
    stop: "Stop browser",
    reset: "Reset profile",
    resetSub:
      "Stops the browser and deletes its profile with every sign-in, cookie and its history.",
    resetTitle: (name) => `Reset the profile of “${name}”?`,
    resetBody:
      "Every sign-in, cookie, saved password and the history of this browser are deleted. Its name, settings and assignments stay.",
    remove: "Delete browser",
    removeSub: "Stops the browser and deletes it with its profile.",
    removeTitle: (name) => `Delete “${name}”?`,
    removeBody:
      "The browser, its profile with every sign-in and its assignments are deleted. Sessions using it lose it at once.",
    removeConfirm: "Delete",
    busy: "Working …",
  },
  takeOver: "Take over browser",
  handBack: "Hand back",
  host: {
    noApp:
      "AgentPier has no browser app of its own on this computer. Install one so that sessions can use browsers.",
    startFailed: "The browser app could not be started on this computer.",
    unknown: "Browsers cannot start on this computer right now.",
    install: "Install browser",
    installSub:
      "Downloads Chrome for Testing into AgentPier's data directory. Your own browsers stay untouched.",
    installing: "Installing the browser …",
  },
  errors: {
    BROWSER_INVALID: "Check the entries: the name needs 1 to 60 characters.",
    BROWSER_NOT_FOUND: "This browser no longer exists.",
    BROWSER_NAME_TAKEN: "A browser with this name exists already. Choose another name.",
    BROWSER_NO_APP:
      "AgentPier has no browser app of its own on this computer. Install one first.",
    BROWSER_NO_DISPLAY:
      "This computer has no display for a visible browser. Turn on Headless for this browser.",
    BROWSER_START_FAILED: "The browser could not be started. Try again.",
    BROWSER_UNAVAILABLE: "Browsers are not available right now. Try again in a moment.",
    BROWSER_ASSIGNMENT_INVALID:
      "One of the chosen browsers no longer exists. Check the choice and save again.",
    BROWSER_SESSION_INELIGIBLE:
      "This session cannot use browsers: only your own interactive coding sessions can.",
    BROWSER_HELD: "You control this browser at the moment.",
    BROWSER_BUSY: "A session is using this browser right now.",
    BROWSER_CLOSED: "The browser closed meanwhile.",
    BROWSER_TAB_UNRESPONSIVE:
      "A tab of this browser is not answering. Reload the tab or open another one.",
    BROWSER_TAB_CRASHED:
      "A tab of this browser crashed. Reload the tab or open another one.",
    BROWSER_DIALOG_OPEN:
      "A page of this browser shows a dialog of its own and waits for the answer. Answer it to go on.",
    BROWSER_PENDING:
      "A change of this browser is still running. Wait for it, then try again.",
  },
  unknownCode: (code) => `The request was refused (${code}).`,
  live: {
    subtitle: "Live view",
    picture: (name) => `Live view of the browser “${name}”`,
    holder: (name) => `Used by “${name}”`,
    holderUnnamed: "Used by a session",
    takeOverHint:
      "Take over the browser to sign in or solve a check. Sessions wait meanwhile.",
    controlMine:
      "You control the browser. Sessions wait until you hand it back, and the session that uses it is told both times.",
    controlWarning: "Without input the browser goes back to the sessions in a minute.",
    stopBody:
      "A session uses the browser or someone controls it. Stopping closes its tabs now; the next call starts it again.",
    keyboard: "Keyboard input for the browser",
    follow: "Follow the session",
    privacy:
      "Only you see this view. AgentPier stores no pictures, and takeovers are not recorded.",
    reasons: {
      missing: "This browser no longer exists.",
      request: "The browser is not answering. Trying again.",
      service: "The browser is not ready yet.",
    },
    navigationBlocked:
      "This browser may not open this address. To open addresses in your network, turn on “Allow private networks” for it.",
  },
  session: {
    title: "Browsers",
    summary: "Which browsers this session may use.",
    hint: "The session uses a browser through its AgentPier tools: it opens pages, reads them as numbered elements, clicks and types. One session at a time uses a browser.",
    scope:
      "Browsers of the session's project show as Project managed; remove them on the browser or under Projects.",
    typeLabel: "Browser",
    empty: "There are no browsers yet. Add one under Browsers.",
    manage: "Manage browsers",
    liveGroup: "Live view",
    loading: "Loading the session's browsers …",
    busy: "Saving …",
    saved: "Saved. The session can use the change with its next call.",
    tools: {
      ready: "The session has the AgentPier tools that carry the browser tools.",
      missing:
        "The session started without AgentPier tools, so it gets no browser tools. Reload it with AgentPier tools to use browsers.",
    },
    ineligible:
      "This session cannot use browsers: only your own interactive coding sessions can.",
    projectManaged: "Project managed",
    explicit: "Assigned to this session",
    removeExplicit: "Remove assignment",
    launchHint:
      "Sessions you start also get the browsers of their project. The session uses them through its AgentPier tools.",
    launchSummary: (count) => (count === 1 ? "1 browser" : `${count} browsers`),
    toolsOff:
      "Without AgentPier tools the session gets no browser tools: switch them on above.",
  },
  project: {
    group: "Browsers",
    assign: "Assign browser",
    none: "No browser belongs to this project. Sessions you start here get the browsers assigned to it.",
    noBrowsers: "There are no browsers yet. Create one under Browsers.",
    remove: (name) => `Remove “${name}” from this project`,
    open: (name) => `Open the browser “${name}”`,
  },
  search: {
    sessionBrowsers: "Browsers",
    liveView: "Live view",
    newBrowser: "New browser",
    // Former and other names people use for the page.
    webBrowser: "Web browser",
    sessionBrowser: "Session browser",
  },
};
