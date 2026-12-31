export const launchDialogCopy = {
  sessionSection: "Session",
  executionSection: "Execution",
  extensions: "Extensions",
  busEnabled: "AgentBus on",
  busDisabled: "AgentBus off",
  toolsEnabled: "AgentPier tools on",
  toolsDisabled: "AgentPier tools off",
  sshSummary: (count) => (count ? `${count} SSH connections` : "No SSH"),

  taskProfile: "Task profile",
  noTaskProfile: "No task profile",
  profileUnavailable: "This task profile is unavailable. Please choose another profile.",
  profileSessionHint:
    "The profile presets the launch options. Changes apply only to this session. Changing the CLI preserves instructions and parameters while resetting access, model and launch mode.",
  // Names of a task profile's permission modes (cliTool:mode), shown instead of the
  // CLI's raw value.
  profileModeNames: {
    "claude:default": "Default",
    "claude:manual": "Manual",
    "claude:acceptEdits": "Accept edits",
    "claude:plan": "Plan only",
    "claude:auto": "Auto · with safety checks",
    "claude:dontAsk": "Don't ask",
    "claude:bypassPermissions": "Bypass permissions · no prompts",
    "codex:on-request": "On request · the model asks when needed",
    "codex:never": "Never ask",
    "opencode:ask": "Ask",
    "opencode:auto": "Auto · approve requests automatically",
  },
  profileMode: (mode) => `Profile · ${mode}`,
  profileModeDescription: (mode) => `Uses permission mode ${mode} from the task profile.`,

  nativeModeDescription:
    "Uses the permissions in your tool profile and its native defaults.",
  codexYoloDescription:
    "YOLO runs commands without approval prompts or a sandbox. Applies only to this new session.",
  claudeAutoDescription:
    "Auto evaluates actions using Claude’s safety checks. Availability depends on version, model and account policies; approval prompts may still appear.",
  claudeBypassDescription:
    "Claude runs every command and change without asking. Use it only in trusted projects, ideally with a sandbox profile. Applies only to this new session.",
  stopSignIn: "Stop the sign-in session",
  stoppingSignIn: "Stopping the sign-in session …",
  rememberedFromLastSession: "Preselected from your last session.",
  opencodeAutoDescription:
    "Auto approves permission requests automatically. Explicit denials remain active. Applies only to this new session.",
  codingSessionDescription: "A real terminal. Your tool, your account, your project.",
  shellSessionDescription:
    "A local shell for commands and tools in your working directory.",
  sessionNameLabel: "Session name",
  sessionNamePlaceholder: "e.g. Redesign website",
  nativeModeOption: "Standard · tool defaults",
  codexYoloOption: "YOLO · no approval prompts or sandbox",
  claudeAutoOption: "Auto · with safety checks",
  claudeBypassOption: "No permission prompts · no checks",
  opencodeAutoOption: "Auto · approve requests automatically",
  agentbusLaunchLabel: "AgentBus · connect sessions in the same project",
  agentbusLaunchHint:
    "CLIs can send messages to each other. This may trigger additional model work.",

  sandboxSection: "Sandbox",
  sandboxProfile: "Sandbox profile",
  noSandboxProfile: "No sandbox",
  sandboxUnavailable: "nono is not installed on this machine.",
  sandboxUnavailableForTaskProfile:
    "The sandbox profile is unavailable for task-profile launches.",
  sandboxProfileRefused: (name) => `${name} · cannot start`,
  sandboxProfilesRefused:
    'Profiles that cannot start control the network through nono\'s proxy, which nono cannot use for sessions. To use a built-in one (network_profile), extend it in a profile of your own with "network_profile": null, then without a network filter. Remove allow_domain and upstream_proxy in the profile itself; a profile that extends it keeps them.',
  sandboxHint:
    "The session's coding CLI runs inside nono with this sandbox profile. AgentPier adds the access its own integrations need.",
  sandboxLoginLocal:
    "The sandbox cannot read this account's sign-in: Claude Code keeps it in the macOS keychain, which no sandbox profile may open. The session will start signed out. For sandboxed sessions, use a Claude account with a separate profile.",
  sandboxLoginPending:
    "This account's sign-in is still in the macOS keychain, which the sandbox cannot read. AgentPier moves it into the account's folder as soon as no session of this account is running. Until then a sandboxed session cannot be started. Stop the account's sessions, then start this one.",
  sandboxBadge: (sandboxProfile) => `Sandbox · ${sandboxProfile}`,
};
export const sessionWorkspaceCopy = {
  openNavigation: "Open navigation",
  interruptKeyboardLabel: "Interrupt with Control C",
  sessionTitleDescription: "Account removed",
  routeTitle: "Connection route",
  terminalTab: "Terminal",
  chatTab: "Chat",
  switchView: (current) => `${current}, switch view`,
  terminalTopbarDisconnected: "Disconnected · retrying …",
  chatNotice: "Loading terminal …",
  keyboardToolbarAriaLabel: "Terminal keyboard",
  startedByAgent: (name) => `Started by agent ${name}`,
  ticket: (label) => `Ticket: ${label}`,
  sessionFooterLabel: "The session keeps running when the browser is closed.",
  changesTab: "Changes",
  changesTabCount: (n) => `Changes, ${n} changed ${n === 1 ? "file" : "files"}`,
};

export const sessionChangesCopy = {
  loading: "Loading changes …",
  notRepository: "This session's folder is not a Git repository.",
  workspace: "Workspace",
  sessionDirectory: "Session directory",
  baseMergeBase: (name) => `Since the branch point with ${name}`,
  baseStart: "Since the session started",
  baseFirstOpen: "Since this session was first viewed after the update",
  baseHead: "Uncommitted changes only",
  noChanges: "No changes in this workspace.",
  sendToAgent: (n) => `Send to agent (${n})`,
  copiedLocked:
    "The chat is still delivering a message, so the review notes were copied to the clipboard instead.",
  copiedNoChat:
    "This session has no chat. The review notes were copied to the clipboard.",
  batchTooLong:
    "The review notes and the current draft are longer than 32,000 characters. Resolve some comments or send the draft first.",
  showBatchTitle: "Review notes",
  showBatchHint:
    "The clipboard is not available here. Copy the review notes and paste them into the agent's input.",
};

export const sessionReloadCopy = {
  routeChanged: (from, to) =>
    `The route changed since this session started (before: ${from}, now: ${to}). Reasoning data from the earlier conversation cannot be carried over.`,
  routeUnavailable: (from) =>
    `The connection no longer offers a route for this CLI (before: ${from}). The reload may fail; check the connection's routing first.`,
  modelNotKept: (displayed, model) =>
    `The model "${displayed}" could not be carried over. The session continues with ${model}, the model it was started with. Choose the model again in the session if you need it.`,
  modelNotKeptDefault: (displayed) =>
    `The model "${displayed}" could not be carried over. The session continues with the CLI's default model. Choose the model again in the session if you need it.`,
  retryCurrent: "Retry with current account",
  switchTitle: "Continue with another account",
  switchSummary:
    "Resume this exact conversation with another signed-in account for the same CLI. That account gets the whole history, including the files the CLI read.",
  switchDetails:
    "The conversation is copied; credentials stay separate and the original stays with its account. AgentPier answers Claude Code's questions about the copy and about trusting the folder for you.",
  switchNow: "Switch account & resume",
  targetAccount: "Target account",
  chooseAccount: "Choose an account …",
  noAccounts:
    "Create another account for this CLI under CLIs and extensions › Accounts and sign in first.",

  openTerminal: "Open terminal",
  terminalHint:
    "If the CLI asks to allow hooks or trust the project, confirm in the terminal. Reload continues when you close this dialog.",
  submitting: "Sending reload request …",
  prepareFailed:
    "The reload request could not be prepared. Try a browser with secure connection support.",
  title: "Reload & resume",
  hint: "Restart the CLI with this exact conversation and refreshed integrations. Your session, chat draft and assigned hosts stay in place.",
  loading: "Checking whether this conversation can resume …",
  now: "Reload now",
  queue: "Wait until idle",
  cancel: "Cancel queued reload",
  interrupt: "I understand that reloading now interrupts the current work.",
  uncertain:
    "The session is busy or its activity is uncertain. Wait until confirmed idle, or acknowledge the interruption.",
  unsupported: "This session cannot be reloaded.",
  unverified:
    "The native conversation has not been verified yet. The running process will stay untouched.",
  unverifiedStopped:
    "This session has ended and its native conversation could not be verified, so it cannot be resumed. Start a new session in the same folder, or remove this one.",
  startNew: "New session in this folder",
  remove: "Remove session",
  failed: "Reload failed. You can retry with the same conversation.",
  requestFailed:
    "The reload request could not be confirmed. Retry the same request to safely check its result.",
  retry: "Retry request",
  waiting: "Reload queued · waiting until idle",
  reloading:
    "Waiting for the resumed conversation · confirm any prompts in the terminal.",
  completed: "Conversation resumed with refreshed integrations.",
  promptHookReview:
    "Codex asks to review a new or changed hook: choose “Trust all and continue” in the terminal. AgentPier changes its own hook when the session's integrations change.",
  promptFolderTrust:
    "Claude Code asks whether you trust this folder: choose “Yes, I trust this folder” in the terminal.",
  promptStartup:
    "The CLI is waiting for an answer in the terminal. Answer it there; the reload continues afterwards.",
  refresh: "Check again",
};

export const sessionInterruptionCopy = {
  failedUnknown: "This session was interrupted and could not be resumed automatically.",
  resuming: "This session was interrupted and is being resumed automatically …",
  disabled:
    "This session was interrupted. Automatic resume is off; use Reload & resume to continue it.",
  failed: (reason) =>
    `This session was interrupted and could not be resumed automatically: ${reason}`,
  reasons: {
    "unsupported-session": "this session type cannot be resumed.",
    "native-session-unverified": "its conversation could not be verified.",
    "prepare-failed": "the restart could not be prepared.",
    "reload-failed": "the reload failed.",
    timeout: "the CLI did not confirm the conversation in time.",
    "attempt-interrupted": "AgentPier restarted during the attempt.",
  },
};

export const sessionListCopy = {
  agentBadge: (name) => `Agent ${name}`,
};
