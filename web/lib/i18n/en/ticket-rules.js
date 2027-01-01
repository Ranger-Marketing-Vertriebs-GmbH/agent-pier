// Label rules in a project's Tickets tab: the rule list, its states and errors, and the
// origin line of a queued ticket a rule picked up.
export const ticketRulesCopy = {
  title: "Label rules",
  add: "Add label rule",
  pause: "Pause",
  resume: "Resume",
  rowActions: (label) => `Actions for label rule ${label}`,
  deleteTitle: (label) => `Delete label rule "${label}"?`,
  deleteBody:
    "The rule stops picking up tickets. Tickets it already picked up stay in the queue and are never picked up again, not even by a new rule with this label.",
  empty:
    "No label rules yet. A rule adds every open ticket with its label to the queue, once.",
  picked: (count) => (count === 1 ? "1 ticket picked up" : `${count} tickets picked up`),
  onlyBy: (names, more) =>
    more > 0 ? `Only issues by ${names} and ${more} more` : `Only issues by ${names}`,
  paused: "Paused",
  active: "Active",
  failing: "Error",
  loadFailed: "The label rules could not be loaded.",
  locked: {
    newerVersion:
      "Label rules were saved by a newer AgentPier version. They are off and read-only until that version runs again.",
    unreadable:
      "The label rules file cannot be read. Rules are off and read-only until the file can be read and AgentPier restarts.",
  },
  fromRule: (label) => `From label rule "${label}"`,
  fromDeletedRule: "From a deleted label rule",
  capped: {
    github:
      "Only the newest 300 open issues and pull requests with this label are checked; older ones are not picked up.",
    plane:
      "Only 500 work items, closed ones included, are checked; tickets with this label beyond them are not picked up.",
  },
  errors: {
    labelGone: "The label does not exist in the ticket source.",
    queueFull: "The queue is full. Further tickets are picked up once there is room.",
    notConnected: "The ticket source or GitHub is no longer connected for this project.",
    projectGone: "The project no longer exists.",
  },
};

// The dialog that adds or edits a label rule.
export const labelRuleDialogCopy = {
  titleNew: "Add label rule",
  titleEdit: "Edit label rule",
  source: "Source",
  label: "Label",
  labelHint:
    "The label's name; case and spaces around it don't matter. Open tickets that already carry it are picked up too.",
  authors: "Only issues by",
  authorType: "GitHub account",
  authorsOpen:
    "With nobody chosen, every issue with this label starts work, no matter who created it.",
  authorsLimited:
    "The rule picks up only issues one of these accounts created. They still need the label.",
  authorsFull: (max) => `A rule takes at most ${max} accounts.`,
  authorsFailed:
    "The list of accounts could not be loaded from GitHub. You can type any name.",
  authorInRepository: "In the repository",
  authorOfIssue: "Has an open issue",
  authorSelected: "selected",
  authorRemove: (name) => `Remove ${name}`,
  authorPending: (text) =>
    `“${text}” has not been added yet. Choose the name in the list or clear the field.`,
  allowMergeWarning:
    "Anyone who can set this label can get the work on their ticket merged. Use a label only trusted people can set.",
  intro: "Each ticket the rule picks up joins the queue and runs with these settings.",
  paused: "Paused",
  pausedHint: "A paused rule picks up no tickets until you resume it.",
  save: "Save rule",
};
