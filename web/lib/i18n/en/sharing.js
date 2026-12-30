export const sharingCopy = {
  cli: "CLI",
  description:
    "Local extensions are shared by all accounts using this CLI. Codex default marketplace plugins and credentials stay account-specific. Changes load when the next session starts. What changes in an account that has run a sandboxed session is shared only when you take it over.",
  import: "Import existing account configurations",
  imported: "Existing extensions were merged.",
  conflicts:
    "Some existing definitions differ. The shared version takes precedence; originals are preserved.",
};
export const heldExtensionsCopy = {
  title: "Changes from sandboxed accounts",
  description: (accounts, cli) =>
    `Sandboxed sessions have run in: ${accounts}. What is added or changed in the extensions of such an account stays there. Other ${cli} accounts get it only when you take it over.`,
  empty: "Nothing is waiting for your decision.",
  unreadable: (account) =>
    `The configuration of “${account}” cannot be read. Check its files.`,
  kinds: {
    mcp: "MCP server",
    plugin: "Plugin",
    marketplace: "Marketplace",
    skill: "Skill setting",
    subagent: "Subagent setting",
    setting: "Setting",
  },
  entry: (kind, name) => `${kind} “${name}”`,
  added: "added",
  changed: "changed",
  arguments: (count) => (count === 1 ? "1 argument" : `${count} arguments`),
  takeOver: "Take over",
  takeOverTitle: (entry) => `Take over ${entry}?`,
  takeOverBody: (account, cli) =>
    `A sandboxed session can have written this entry in “${account}”. After you take it over, every ${cli} account loads it when its next session starts, also outside a sandbox.`,
  replaces: "It replaces the shared version.",
  runs: (command) => `Source or command: ${command}`,
  environment: (keys) => `Environment variables: ${keys}`,
  check: (folder) => `Check the whole entry in the account's folder first: ${folder}`,
  inAccount:
    "It names files in the account's folder. Sandboxed sessions of this account can still change them after you take it over.",
  discard: "Discard",
  discardLabel: (name, account) => `Discard “${name}” from “${account}”`,
  discardTitle: (entry) => `Discard ${entry}?`,
  discardBody: (account, replaces) =>
    replaces
      ? `“${account}” gets the shared version back.`
      : `The entry is removed from “${account}”.`,
  more: (count) => `${count} more entries appear once these are decided.`,
};
