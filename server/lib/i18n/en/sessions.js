/** English product copy, addressed through the same semantic keys as the German catalog. */
export const sessions = Object.freeze({
  invalidSandboxProfile: "Invalid sandbox profile.",
  sandboxTemporaryFolder:
    "The session was not started: no temporary folder for the sandbox could be created in the session's folder.",
  sandboxFolderReplaced:
    "The session was not started: a folder the sandbox would open was replaced by a link or belongs to another user.",
  sandboxProfileUnverified:
    "The session was not started or reloaded: nono did not confirm its sandbox profile. Check the profile with “nono profile validate” or choose another one. nono's answer is in the server log.",
  filesLeft:
    "The session was deleted, but some of its files could not be removed. The server log has the details.",
  sandboxUnavailable:
    "nono is not installed on this machine. The session was not started.",
  sandboxProfileUnknown:
    "This sandbox profile is unavailable. Please select another one.",
  sandboxProfileNeedsProxy: (profile, override) =>
    `The session was not started or reloaded: nono cannot start the sandbox profile “${profile}” here, because it controls the network through nono's proxy. Choose another profile, or create one of your own that extends it and turns that off: "network": { ${override} }. The network filter is then gone.`,
  sandboxProfileSetsProxy: (profile, settings) =>
    `The session was not started or reloaded: nono cannot start the sandbox profile “${profile}” here, because it controls the network through nono's proxy (${settings}). Choose another profile, or remove that setting where it stands: in the profile itself or in one it extends. A profile that only extends this one keeps it.`,
  sandboxProfileNoAnswer: (profile) =>
    `The session was not reloaded and its CLI keeps running: nono did not say in time whether it can start the sandbox profile “${profile}”. Try again later.`,
  sandboxNotForLogin: "Sign-in sessions cannot run in the sandbox.",
  sandboxLoginPending:
    "The session was not started: this account's sign-in is still in the macOS keychain, which a sandbox cannot read. Stop the account's sessions; AgentPier then moves the sign-in into the account's folder. After that, start the sandboxed session again.",
  sandboxNotForPipeline: "Pipeline steps cannot run in the sandbox in this version.",
  sandboxNotForTaskProfile:
    "Sandbox profiles are unavailable when launching with a task profile.",
  invalidAgentBusSelection: "Invalid AgentBus selection.",
  invalidAgentAccess: "Invalid agent access.",
  agentAccessCodingOnly:
    "Only running coding sessions (Claude Code, Codex, OpenCode) can talk to an agent.",
  talkAgentNotFound: "This agent does not exist, or this session may not talk to it.",
  talkInvalid:
    "The message to the agent is empty, longer than 8000 characters or contains control characters.",
  talkLimit: (seconds) =>
    `Too many messages between this session and the agent. Try again in ${seconds} seconds.`,
  talkAccessRevoked:
    "This session's AgentPier access ended or was renewed; this call cannot reach the agents.",
  talkUnavailable: "The agent cannot be reached right now.",
  sandboxProfilesRateLimited:
    "Too many requests for the sandbox profiles. Please try again in a minute.",
  loginName: (accountName) => `${accountName} · Sign-in`,
  sessionLimitReached: "At most 30 sessions at a time. Please stop a session first.",
  loginSessionOpen: (name) =>
    `The sign-in session "${name}" of this account is still open. Finish or stop it before starting a session.`,
  loginStarting:
    "A sign-in for this account is starting. Wait for it to finish, then start the session.",
  stopBeforeLogin: "Please stop this account's running sessions before a new sign-in.",
  invalidAdapterConfiguration: "The session's adapter configuration is invalid.",
  invalidNativeBinding: "Invalid native session binding.",
  invalidNativeBindingKey: "Invalid key for the native session binding.",
  nativeProjectMismatch: "The native session belongs to a different project.",
  nativeProcessAlreadyBound: "Another running process has already bound this session.",
  codexHooksCannotBeMerged: "The temporary Codex hooks cannot be merged safely.",
  unknownCodexHookFormat: "The temporary Codex hooks have an unknown format.",
  activityWorking: "Working",
  activityReady: "Ready",
  activityLimited: "Limit reached",
  activityWaiting: "Waiting for input",
  activityUnknown: "Activity unknown",
  activityStopped: "Stopped",
  shellConfigurationRestricted:
    "Shell sessions only use the local terminal without AgentBus or a CLI launch mode.",
  shellModelPickerUnavailable: "Model selection is not available in shell sessions.",
  loginModelPickerUnavailable: "Model selection is not available during sign-in.",
  stopped: "The session has stopped.",
  nativeProcessStopped: "The native session process has stopped.",
  nativeSessionIdMissing: "The native session ID is missing.",
  nativeBindingAlreadyExists: "This native session binding already exists.",
  invalidName: "Invalid session name",
  notFound: "Session not found",
  invalidOptions: "Invalid session options",
  invalidTool: "Invalid session tool",
  invalidWorkingDirectory: "Invalid working directory",
  invalidExecutable: "Invalid executable",
  invalidArguments: "Invalid command arguments",
  invalidEnvironment: "Invalid environment",
  alreadyExists: "Session already exists",
  invalidControlKeys: "Invalid control keys",
  invalidSubmitFlag: "Invalid submit flag",
  reloading: "Session is reloading",
  stopBeforeDelete: "Stop the running session before deleting it",
  toolAccessIneligible:
    "Reverse Engineer Anything and Craft Anything can only be granted to a coding session, not to a sign-in session, a terminal or a pipeline step.",
  toolsStandaloneOnly:
    "AgentPier tools are only available to standalone coding sessions.",
  nativeModelNativeOnly:
    "A native model can only be selected for a native coding session.",
  invalidNativeModel:
    "The native model must be an exact model identifier of up to 200 characters.",
});
