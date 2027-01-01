export const requestCopy = {
  reloadRequired:
    "This Claude session needs a one-time update for chat questions. Run /reload-plugins in the terminal. Your conversation stays open.",
  legacyQuestion:
    "Claude asked a question, but this session did not send its choices to chat. Answer in the terminal, then run /reload-plugins.",
  hookTrustTitle: "Review Codex hooks",
  hookTrustDescription:
    "Codex is waiting for hook approval. Trusted hooks can run outside the sandbox. Your chat draft is preserved until you decide.",
  hookTrustAllow: "Trust hooks and continue",
  hookTrustSkip: "Continue without trusting",
  folderTrustTitle: "Trust Claude workspace",
  folderTrustDescription:
    "Claude is waiting for permission to read, edit and execute files in this workspace. Your chat draft is preserved until you decide.",
  folderTrustAllow: "Trust folder and continue",
  folderTrustExit: "Exit session",
  startup: {
    theme: {
      title: "Choose Claude text style",
      description:
        "Claude asks for the terminal text style on its first start. You can change it later with /theme. Your chat draft is preserved until you decide.",
    },
    apiKey: {
      title: "Confirm API key for Claude",
      description:
        "Claude detected this account's API key in its environment and asks whether to use it.",
    },
    securityNotes: {
      title: "Claude security notes",
      description:
        "Claude shows security notes on its first start. You are responsible for Claude's actions and should review them, especially when running code.",
    },
    login: {
      title: "Claude login required",
      description:
        "This account is not logged in yet. Login needs a browser code and is completed in the terminal.",
    },
    autoModeDefault: {
      title: "Make auto mode the default?",
      description:
        "Claude asks whether auto mode should become this account's default permission mode. In auto mode Claude checks each tool call for risky actions, runs those it assesses as lower-risk and blocks the rest. Your chat draft is preserved until you decide.",
    },
    autoModeBilling: {
      title: "Claude auto mode billing notice",
      description:
        "Claude reports that this session's auto mode classifier requests are still billed as before. Continuing keeps auto mode working; cancelling interrupts the action that is waiting. Your chat draft is preserved until you decide.",
    },
    modelChoice: {
      title: "Use a newer Codex model?",
      description:
        "Before it starts, Codex asks whether this session should move from its current model to a newer one. The new model then also becomes this account's default. Codex remembers the answer and does not ask again for the current model. Your chat draft is preserved until you decide.",
    },
    addedFolder: {
      title: "Add the chat attachment folder",
      description:
        "Claude asks whether it may read, edit and execute files in this folder. AgentPier created it for this session to hold the images you attach in chat. Exiting ends the session. Your chat draft is preserved until you decide.",
    },
    sessionOwner: {
      title: "This conversation belongs to another account",
      description:
        "Another account started this conversation. To go on, Claude copies it to the account this session uses now; the original stays with the other account.",
    },
    sessionCopy: {
      title: "Copy the conversation to this account?",
      description:
        "The account this session uses now gets the whole history, including the files Claude read.",
    },
    unknown: {
      title: "Claude is waiting for input",
      description:
        "Claude shows a startup menu that chat does not recognize. Continue in the terminal; chat sends nothing until then.",
    },
  },
  startupOptions: {
    apiKey: { yes: "Use API key", no: "Do not use (recommended)" },
    securityNotes: { continue: "Continue" },
    autoModeDefault: {
      accept: "Make auto mode the default",
      decline: "Keep the current mode",
    },
    autoModeBilling: { continue: "Continue in auto mode", cancel: "Cancel the action" },
    modelChoice: { try: "Use the new model", existing: "Keep the current model" },
    addedFolder: { add: "Add folder and continue", exit: "Exit session" },
    sessionOwner: { copy: "Copy and continue", exit: "Exit session" },
    sessionCopy: { continue: "Copy and continue", cancel: "Go back" },
  },
  title: "Native requests",
  permission: "Approval required",
  question: "Answer required",
  codexQuestion: "Question from Codex",
  codexQuestionHint:
    "Codex does not wait for the answer. You can also ignore the question and write a message.",
  progress: (current, total) => `Question ${current} of ${total}`,
  next: "Next question",
  previous: "Previous question",
  answer: "Send answer",
  handoff: "Answer in terminal",
  terminal: "Open terminal",
  terminalApproval: "Claude is waiting in the terminal for your approval.",
  dismissNotice: "Dismiss",
  unknown: "Delivery uncertain. Check the terminal.",
  responding: "Delivering answer …",
  required: "Please answer every question fully.",
  other: "Other answer",
  otherLabel: (prompt) => `Other answer: ${prompt}`,
  decline: "Decline",
  declineConfirm: "Confirm decline",
  note: "Note for Claude (optional)",
  noteLabel: (prompt) => `Note for Claude: ${prompt}`,
  preview: (label) => `Preview: ${label}`,
  details: "Requested action",
  // AgentPier's own option labels by their stable key (server/features/requests/
  // option-labels.js); labels a CLI wrote itself arrive as they are.
  optionLabels: {
    once: "Allow once",
    turnAllow: "Allow for this turn",
    sessionAllow: "Allow for this session",
    always: "Always allow",
    deny: "Deny",
    cancel: "Cancel",
    planAcceptEdits: "Approve plan and auto-accept edits",
    planApprove: "Approve plan and review each edit",
    planKeep: "Keep planning",
    rememberSession: "Always allow in this session",
    rememberProject: "Always allow in this project",
  },
  claudeOptions: {
    allow: "Allow once",
    always: "Always allow",
    deny: "Deny",
  },
  alwaysRules:
    "Always allow saves these rules for this Claude account, in every project:",
  planTitle: "Plan ready for review",
  plan: "Proposed plan",
  planHint:
    "Keep planning stops Claude so you can send feedback in chat. With a note, Claude revises the plan right away.",
  planOptions: {
    acceptEdits: "Approve and auto-accept edits",
    approve: "Approve and review each edit",
    keep: "Keep planning",
  },
  // Denying with a note the model reads.
  rejectNote: {
    open: "Deny with a note",
    label: "Note for the model",
    send: "Deny and send note",
  },
  planNote: {
    open: "Keep planning with a note",
    label: "Feedback on the plan",
    send: "Send note and keep planning",
  },
  cwd: "Working directory",
  fromAgent: (agent) => `From the ${agent} agent`,
  scopes: {
    turn: "For this turn",
    once: "Once",
    session: "This session",
    persistent: "Permanently",
    project: "This project",
  },
  // "Always allow" for one program or tool, remembered by AgentPier.
  // Tools without a program whose name does not explain itself.
  rememberTools: { "item/fileChange/requestApproval": "file changes" },
  remember: {
    session: (what) => `Always allow ${what} in this session`,
    project: (what) => `Always allow ${what} in this project`,
  },
  // Above the options of a command a remembered program does not cover.
  exactOnly: (programs) =>
    `An approval for ${programs} does not cover this form: it can delete data, write outside the project or change what git runs. "Always allow" remembers exactly this command.`,
  loading: "Loading native requests …",
};
