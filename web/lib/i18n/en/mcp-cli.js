export const mcpCliCopy = {
  unsupported: {
    transport: "Codex and OpenCode do not support SSE servers.",
    cwd: "Claude Code cannot start a local command in a working directory; Codex and OpenCode can.",
    placeholder:
      "Coding CLIs cannot use a server with agent placeholders; give it to agents only.",
  },
  removedOnSave: (cli, name) => `Saving removes ${name} from ${cli}.`,
  statuses: {
    written: "written",
    pending: "will be written at the next save or session start",
    conflict: "edited by hand in the CLI",
    "name-taken": "the name is already used by another entry in the CLI",
    error: "could not write",
  },
  reasons: {
    unreadable: "its configuration file cannot be read",
    "too-large": "its configuration file is larger than 64 MiB and stays unchanged",
    duplicate: "the name appears in more than one of its configuration files",
    package: "its package is not installed yet or is missing",
    changed: "its configuration file kept changing; save again",
    layout:
      "its configuration file cannot be edited in place without changing other entries",
    "write-failed": "its configuration file cannot be written",
    failed:
      "its MCP servers could not be prepared; AgentPier tries again at the next session start",
    transport: "it does not support this connection type",
    cwd: "it cannot use a working directory",
    placeholder: "it cannot use agent placeholders",
    invalid: "it cannot take the server as it is",
    proxy:
      "the values are in the key vault and AgentPier's MCP proxy is not running yet; the entry follows once it runs",
    vault:
      "the header values are in the key vault, which AgentPier does not use now; enter the headers again",
  },
  statusLine: (cli, status) => `${cli}: ${status}`,
  errorWithReason: (reason) => `could not write: ${reason}`,
  overwrite: "Write AgentPier's version",
  overwriteFor: (cli, name) => `Write AgentPier's version of ${name} to ${cli}`,
  adoptChange: "Adopt the change",
  adoptChangeFor: (cli, name) => `Adopt the change to ${name} from ${cli}`,
  adopt: "Adopt",
  // A name taken by another entry: adopting makes that entry this server's.
  adoptTaken: "Take over the CLI's entry",
  adoptTakenFor: (cli, name) =>
    `Take over ${cli}'s own entry ${name}: it becomes this server's definition`,
  oauthConnected: (cli) => `Logged in in ${cli}`,
  // Codex status is read from the owner's own profile only (~/.codex).
  oauthConnectedCodex: "Logged in in your Codex profile (~/.codex)",
  oauthLoginCodex: (command) => `Log in once in your Codex profile: ${command}`,
  oauthUnknownCodex: (command) =>
    `If your Codex profile asks for a login: run ${command}`,
  // Brokered logins in AgentPier-managed Codex accounts (McpCodexAccounts.jsx).
  codexAccountsTitle: "Codex accounts",
  codexAccountsFor: (name) => `Codex accounts for ${name}`,
  codexAccountsHint:
    "Each Codex account managed by AgentPier keeps its own login. New sessions of the account use it.",
  codexAccountsNone: "No Codex accounts managed by AgentPier yet.",
  codexAccountStates: {
    connected: "logged in",
    "login-required": "login required",
    unknown: "status unknown",
    pending: "login in progress",
    failed: "login failed",
  },
  codexAccountLine: (account, status) => `${account}: ${status}`,
  codexFailedLine: (account, reason) => `${account}: login failed. ${reason}`,
  codexLogin: "Log in",
  codexLoginFor: (account, name) => `Log in to ${name} in the Codex account ${account}`,
  codexLoggingIn: "Opening login …",
  codexCancel: "Cancel",
  codexCancelFor: (account, name) =>
    `Cancel the login to ${name} in the Codex account ${account}`,
  codexPendingHint:
    "Complete the login in the new tab within five minutes; this list updates by itself.",
  codexOpenLogin: "Open the login page",
  codexOpenLoginFor: (account) => `Open the login page for the Codex account ${account}`,
  codexHttpHint: (port) =>
    `Logging in needs AgentPier's HTTPS address (Tailscale) or a browser on the AgentPier host itself. Open AgentPier one of those ways and log in there, or forward its port over SSH (ssh -L ${port}:127.0.0.1:${port} <AgentPier host>) and open http://127.0.0.1:${port}.`,
  codexReasons: {
    expired: "It was not completed within five minutes.",
    "cli-failed": "Codex could not complete it. Please try again.",
  },
  codexConnected: (account, name) =>
    `The Codex account ${account} is logged in to ${name}. New sessions of this account can use its tools.`,
  codexFailed: (account, name) =>
    `The login of the Codex account ${account} to ${name} failed.`,
  codexConnectedUnnamed: (name) =>
    `A Codex account is logged in to ${name}. New sessions of that account can use its tools.`,
  codexFailedUnnamed: (name) => `The login of a Codex account to ${name} failed.`,
  codexLoginAgain: "Log in again",
  codexLoginAgainFor: (account, name) =>
    `Log in to ${name} again in the Codex account ${account}`,
  oauthLogin: (cli, command) => `Log in once in ${cli}: run ${command}`,
  oauthUnknown: (cli, command) => `If ${cli} asks for a login: run ${command}`,
  oauthLoginSession: (cli, command) => `Log in once: open ${command} in ${cli}`,
  oauthUnknownSession: (cli, command) =>
    `If ${cli} asks for a login: open ${command} in ${cli}`,
  agentsUsing: (names) => `Agents: ${names}`,
  clisUsing: (names) => `CLIs: ${names}`,
  unused: "Not in use yet",
  restartNote: "Running sessions see changes after a restart.",
  foundTitle: "Found in the CLIs",
  foundHint:
    "Entries you added to a CLI yourself. AgentPier leaves them untouched until you adopt them. Values are never shown.",
  foundLoading: "Looking in the CLIs …",
  adopted: (names) => `Adopted: ${names}.`,
  envReferences: (names) =>
    `Uses references to environment variables or files (in ${names}); another CLI or an agent would read them differently, so it stays in the CLI.`,
  unsupportedSettings: (names) =>
    `Uses settings AgentPier does not manage (${names}); it stays in the CLI.`,
  foundNone: "Nothing else found in the CLIs.",
  foundIn: (clis) => `in ${clis}`,
  valueNames: (names) => `Values: ${names}`,
  proposedName: "Name in AgentPier",
  adoptNamed: (name) => `Adopt ${name}`,
  savedAs: (path) => `will be saved as ${path}`,
  commandMissing: "Command not found on this computer.",
  adoptAll: "Adopt all",
  notAdoptable: {
    "unsupported-fields": "Uses settings AgentPier does not manage; it stays in the CLI.",
    invalid: "Cannot be read; it stays in the CLI.",
    duplicate: "Appears in more than one configuration file; it stays in the CLI.",
    "agentpier-proxy":
      "Points to AgentPier's MCP proxy and only works through it; it stays in the CLI.",
  },
  adoptFailed: (name, error) => `${name}: ${error}`,
  stdioCliTitle: "Give coding CLIs a local command?",
  stdioCliWarning:
    "A stdio server runs this command with your user rights. Every session of the selected CLIs starts it, also when you start the CLI in a terminal. Only add commands you trust.",
  stdioCliConfirm: "Confirm and save",
};
