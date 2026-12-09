import { tokenFileReasonCopy } from "./repositories.js";
// Why an MCP server's headers stay in a file, by McpHeaderVault's reason code.
const headerFileReasonCopy = {
  ...tokenFileReasonCopy,
  "insecure-url":
    "the server's address is not HTTPS; plain HTTP is kept only for this computer",
  "outside-limits":
    "more than 16 headers, a name the key vault reserves, or a value it does not accept",
  "vault-full": "the key vault is full",
};
export const mcpServerCopy = {
  title: "MCP servers",
  description:
    "Central MCP servers for agents and coding CLIs. Header and environment values are stored on this computer and are never shown again.",
  loading: "Loading …",
  add: "Add MCP server",
  remove: "Remove",
  removeNamed: (name) => `Remove ${name}`,
  managedNote: (tool) =>
    `AgentPier manages this server together with ${tool}. Its name, command, package and the settings AgentPier sets change on the ${tool} card. You can still add your own settings and choose who uses it.`,
  managedManage: (tool) => `Manage ${tool}`,
  managedEnv: "managed by AgentPier",
  confirmRemove: (name) =>
    `Remove ${name}? Agents that use it lose access immediately. Stored header and environment values are deleted.`,
  confirmRemoveAction: "Remove server",
  save: "Save server",
  saving: "Saving …",
  nameLabel: "Name",
  nameRule:
    "1 to 30 letters, digits, hyphens or underscores, starting with a letter. Tools appear to agents and coding CLIs under this name.",
  transportLabel: "Connection",
  transports: {
    http: "HTTP",
    sse: "SSE",
    stdio: "Local command (stdio)",
  },
  transportLocked: "The connection type cannot be changed after saving.",
  urlLabel: "Address",
  urlHint:
    "The address is shown without its query string or fragment. Change it only to replace the whole stored address.",
  commandLabel: "Command",
  commandHint: "An installed command or an absolute path.",
  resolvedCommand: "Resolved path",
  argsLabel: "Arguments (one per line)",
  cwdLabel: "Working directory (optional, absolute path)",
  referenceNames: (names) => `Affected: ${names}`,
  timeoutsTitle: "Advanced: timeouts",
  timeoutsHint: "Leave a field empty to keep the coding CLI's default.",
  startupTimeoutLabel: "Startup timeout in seconds (1 to 600)",
  startupTimeoutHint:
    "How long Codex waits for the server to start. Only Codex has this setting.",
  toolTimeoutLabel: "Tool timeout in seconds (1 to 3600)",
  toolTimeoutHint:
    "How long one tool call may run in Codex, Claude Code and OpenCode. OpenCode also waits this long to connect.",
  headersLabel: "Headers",
  envLabel: "Environment variables",
  headerNames: "Headers",
  // Where the header values are kept (service-key-storage.js); the reasons read as
  // GitHub's, with the ones only MCP headers have.
  headerStorage: {
    vault: "Headers are kept in the key vault.",
    // A reason code this web app does not know still says the headers are a file.
    file: (reason) => {
      const text = Object.hasOwn(headerFileReasonCopy, reason)
        ? headerFileReasonCopy[reason]
        : null;
      return text ? `Headers stay in a file: ${text}.` : "Headers stay in a file.";
    },
    missing: "Headers are no longer in the key vault. Enter them again.",
  },
  envNames: "Environment",
  noNames: "none",
  nameColumn: "Name",
  valueColumn: "Value",
  newName: "Name",
  newValue: "Value",
  stored: "stored",
  replaceValue: "New value (leave empty to keep)",
  removeValue: "Remove",
  undoRemove: "Keep",
  removedMarker: "will be removed",
  addRow: "Add entry",
  removeRow: "Remove entry",
  secretNote:
    "Stored values can be replaced or removed but are never displayed. Addresses with tokens in the query string are not displayed either.",
  secretPlacement:
    "Put tokens and passwords in header or environment values, never in the address path or the arguments: those are shown.",
  stdioMarker: "stdio, local command",
  stdioBadge: "stdio",
  stdioTelegramSenders:
    "This agent has its own Telegram bot for other people, so it cannot use stdio servers: they run commands on this computer. Remote servers stay available.",
  stdioWarningTitle: "Run a local command?",
  stdioWarning:
    "A stdio server runs this command with your user rights, without a sandbox. Once it is bound to an agent, it starts for every session of every agent, even for agents that never use it. Only add commands you trust.",
  stdioConfirm: "Confirm and save",
  stdioBindingTitle: "Give agents a local command?",
  stdioBindingWarning:
    "The selected stdio servers run local commands with your user rights, without a sandbox. Once bound to an agent, they start for every session of every agent, not only for this agent.",
  stdioBindingConfirm: "Confirm and save",
  agentTitle: "MCP servers",
  agentDescription:
    "Choose which central MCP servers this agent can use. A change applies to the running agent service without a restart.",
  agentNone: "No MCP servers are set up yet. Add them under Connections.",
  agentOpenAccounts: "Open connections",
  agentSaved: "MCP servers saved.",
  pendingNotice: "Saved — will be applied to running agents shortly.",
  temporaryTitle: "MCP servers",
  temporaryNote:
    "Named in the lead agent's team proposal. While it works, a task member uses every MCP server bound to the lead agent. Read only.",
  temporaryNone:
    "The proposal named no MCP servers; the member still uses the lead agent's.",
  teamServers: "MCP servers",
  teamServersNote: "Granted from the lead agent's servers.",
  teamStdioWarning:
    "A listed stdio server runs a local command with your user rights, without a sandbox.",
  teamServersUnavailable:
    "The MCP server list cannot be read right now. The team cannot be approved until it can.",
};
