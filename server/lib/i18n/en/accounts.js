/** English product copy, addressed through the same semantic keys as the German catalog. */
export const accounts = Object.freeze({
  waitForPluginOperation: "Please wait for the running plugin operation to finish.",
  stopBeforeKeyChange: "Please stop this account's sessions before changing the key.",
  stopBeforeDelete: "Please stop this account's sessions first.",
  openCodeDataInUse:
    "OpenCode is still running on this data. Before OpenCode 2 starts for the first time, AgentPier copies the OpenCode 1 data; please stop all OpenCode 1 sessions of this account first.",
  openCodeDataCopying:
    "AgentPier is copying the OpenCode 1 data. Please try again in a moment.",
  openCodeDataCopyFailed:
    "The OpenCode 1 data could not be copied. OpenCode 2 was not started and the data is unchanged. The server log has the details.",
  openCodeDataCopyNoSpace:
    "There is not enough free disk space to copy the OpenCode 1 data. OpenCode 2 was not started and the data is unchanged.",
  openCodeDataCopyNoAccess:
    "AgentPier may not read the OpenCode 1 data or write its copy (file permissions). OpenCode 2 was not started and the data is unchanged.",
  openCodeDataCopyDamaged:
    "The OpenCode 1 database is damaged and cannot be copied. OpenCode 2 was not started and the data is unchanged.",
  openCodeDataCopyNotFound: "This data copy does not exist.",
  localAccountName: (toolName) => `${toolName} · Local`,
  notFound: "Account not found.",
  localProfileReadOnly: "The local profile is not modified here.",
  invalidApiKey: "Invalid API key.",
  invalidLaunchMode: "Invalid launch mode for this CLI tool.",
  skipPermissionsAsRoot:
    "“No permission prompts” is unavailable because AgentPier runs as root. Claude Code refuses this mode for root.",
  launchModeRequiresWorkSession:
    "Launch modes apply only to new work sessions, not to sign-in.",
  managedLoginRequired: "Please create a separate account for sign-in.",
  apiKeyLoginConflict:
    "This profile uses an API key. For browser sign-in, please create an account without an API key.",
  cliNotInstalled: (toolName) => `${toolName} is not installed.`,
  supportedShellUnavailable: "No supported local shell is available.",
  generatedProfileReadOnly: "Generated provider profiles cannot be edited.",
  keyRotationOrRemoval: "Choose either key rotation or key removal.",
  providerSwitchKeyRequired:
    "Supply a new API key or remove the saved key when switching providers.",
  generatedProfileNotRemovable:
    "Generated provider profiles retain session history and cannot be removed as accounts.",
  invalidProfileModel: "Invalid profile model.",
  providerProfileNoOAuth:
    "Provider profiles use API keys and cannot start an OAuth login.",
  codexConfigUnreadable:
    "This account's Codex configuration cannot be read. Please check config.toml in the profile.",
  folderUnusable: (account, folder) =>
    `“${folder}” in the profile of the account “${account}” is not a folder or belongs to another user. Replace it with a folder of your own.`,
  folderReplaced: (account, folder) =>
    `The folder “${folder}” in the profile of the account “${account}” is a link. AgentPier does not use it: once a sandboxed session has run in an account, no link there is followed. Replace it with a folder of your own.`,
});
