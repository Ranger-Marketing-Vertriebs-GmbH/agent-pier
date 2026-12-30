export const mcpCopy = {
  sessionTools: "AgentPier tools",
  sessionToolsSummary: "All tools for all projects, accounts and provider connections.",
  sessionToolsLimited:
    "Only the permissions listed below, for selected projects, accounts and provider connections.",
  sessionToolsHint:
    "Remains valid while this session is running, with no time limit. Stopping or deleting the session, or revoking access, ends the grant. Started runs continue after the session ends. Pipeline sessions do not receive this access.",
  title: "MCP & access",
  introduction:
    "Connect your coding CLI to AgentPier and choose which projects and actions it may use.",
  setup: "Connect coding CLI",
  endpoint: "HTTPS MCP address",
  localEndpoint: "Local MCP address",
  localPrerequisites:
    "This HTTP address works only on the computer running AgentPier. Open the CLI and browser authorization there. For a CLI on another computer, set up private HTTPS remote access through Tailscale.",
  prerequisites:
    "Your computer needs an active Tailscale connection to the same tailnet. Open the browser authorization as the AgentPier owner on the computer running the CLI.",
  unavailable: "Set up HTTPS connection",
  unavailableHelp:
    "Remote MCP requires a valid HTTPS address through Tailscale Serve, configured as remoteUrl in AgentPier. Local HTTP is available only through loopback on a fixed server port. Invalid remote access configuration does not automatically fall back to HTTP.",
  connectionHint:
    "Sign-in opens the browser. Review the client, permissions and resources there. To start new runs, also select “Start runs” and the required resources; only read permissions are selected initially. Confirm your selection and return to the CLI.",
  codexHint:
    "Run this on the CLI computer. “Add” already starts browser sign-in. Use the additional login only if sign-in needs to be repeated; it explicitly selects DCR.",
  claudeHint:
    "After adding, open Claude Code and run /mcp. Select AgentPier and start browser sign-in.",
  opencodeHint:
    "Add this entry under mcp.servers in your existing opencode.json; keep your other settings. This configuration uses the OpenCode 2 format.",
  opencodeCheckNote:
    "This command starts OpenCode's own background service, which keeps running until you run opencode service stop. Its first run after a start reports no servers; run it again a few seconds later. If the service was already running when you signed in, it still reports that authentication is needed: run opencode service restart.",
  opencodeLogoutNote:
    'This command uses the same background service and removes the stored sign-in. Its first run after a start answers "MCP server not found" and removes nothing; run it again a few seconds later.',
  opencodeRemove: "Then remove the mcp.servers.agentpier entry from opencode.json.",
  revokeHint:
    "Removing the connection in the CLI does not automatically revoke server access. Also revoke access below.",
  docs: "Official guide",
  add: "Add",
  login: "Sign in",
  retryLogin: "Repeat sign-in if needed",
  check: "Check connection",
  remove: "Remove",
  copy: (label) => `Copy ${label}`,
  copyCommand: (step) => `Copy command: ${step}`,
  copyConfiguration: (step) => `Copy configuration: ${step}`,
  copied: "Copied",
  copyFailed: "Copy failed. Select the text and copy it manually.",
  loading: "Loading MCP access …",
  grants: "Connected clients",
  noGrants: "No clients authorized yet.",
  created: "Authorized on",
  expires: "Expires on",
  lastUsed: "Last used",
  neverUsed: "Not used yet",
  active: "Active",
  expired: "Expired",
  revoked: "Revoked",
  revoke: "Revoke access",
  confirmRevoke: "Revoke now",
  sessionRevokeTitle: (name) => `Revoke AgentPier tools for "${name}"?`,
  sessionRevokeBody:
    "The CLI loses its AgentPier tools immediately. You can grant them again later; they return with the next Reload & resume.",
  grantAgain: "Grant again",
  regranted: "Granted again",
  regrantedHint:
    "The tools return with the next Reload & resume, which restarts the CLI with this conversation.",
  revokeWarning:
    "This client will lose access immediately. Connecting again requires new browser authorization.",
  previous: "Previous grants",
  next: "Next grants",
  page: (page, total) => `Page ${page} · ${total} grants`,
  scopes: "Permissions",
  resources: "Allowed resources",
  resourceHelp:
    "Select individual resources. Without a selection, that resource group remains blocked. Runs using a shared provider require both the source account and the provider connection.",
  projects: "Projects",
  accounts: "Source accounts",
  connections: "Provider connections",
  none: "None",
  consent: "Authorize access",
  consentHelp:
    "This client wants to connect to AgentPier. Its name was supplied by the client. Review the requested permissions before authorizing.",
  clientId: "Client ID",
  callback: "Return to CLI",
  approve: "Authorize selection",
  deny: "Deny",
  returning: "Authorization saved. Returning to CLI …",
  noScopes: "Select at least one permission.",
  expiredRequest: "This request has expired. Start sign-in again in the CLI.",
  invalidRedirect:
    "Could not safely open the return link to the CLI. Start sign-in again.",
  modsAuthorHint:
    "The session may write and submit mods for AgentPier. A mod is code that you approve before it is installed.",
  publishingHelp:
    "Allows publishing steps in pipelines, such as push or pull requests. Enable only if this client should make these changes.",
  scopeLabels: {
    "catalog:read": "Read catalog",
    "definitions:write": "Edit profiles and pipelines",
    "runs:read": "Read runs and results",
    "runs:start": "Start runs",
    "runs:cancel": "Cancel own runs",
    "runs:publish": "Publish",
    "mods:author": "Write and submit AgentPier mods",
  },
};
