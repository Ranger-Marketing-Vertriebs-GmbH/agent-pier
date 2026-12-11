export const sshCopy = {
  accessesTab: "Accesses",
  keysTab: "Keys",
  search: "Search SSH entries",
  searchAccesses: "Search name, host or username …",
  searchKeys: "Search keys or projects …",
  nameConnection: "Name / connection",
  connection: "Connection",
  viewKey: "View key",
  closeDetails: "Close details",
  noMatches: "No matching entries.",
  resetFilters: "Reset filters",
  securityNotes: "Security and backup notes",
  usageUnavailable: "Usage not loaded yet",
  accessCount: (count) => (count === 1 ? "1 access" : `${count} accesses`),

  // Marks a host the session reaches through the sftp_* file tools only.
  sftpBadge: "SFTP",
  type: "Type",
  typeSsh: "SSH",
  typeSftp: "SFTP",
  signIn: "Sign-in",
  signInPassword: "Password",
  signInKey: "Key",
  password: "Password",
  passwordSaved: "Saved. Enter a new password to replace it.",
  passwordHint: "The password is stored on this computer only and is never shown again.",
  passwordRebindHint:
    "The key vault binds the password to this server. Enter it again when you change the host, port, username or host key.",
  passwordMissing: "Password missing",
  passwordMissingHint:
    "The saved password is not available, for example after restoring a backup on another computer. Enter it again.",
  passwordNotInVaultHint:
    "This password is not in the key vault. If it is still a file, restarting AgentPier moves it there; otherwise enter it again.",
  remoteRoot: "Allowed remote folder",
  remoteRootHint:
    "Optional absolute path, for example /srv/files. Agents cannot leave this folder.",
  remoteFolder: "Remote folder",
  noRemoteRoot: "Whole account",
  legacyAlgorithms: "Legacy algorithms (ssh-rsa)",
  legacyAlgorithmsHint:
    "Allows RSA signatures with SHA-1 for this host only. SHA-1 is outdated; turn this on only for old devices that accept nothing else.",
  legacyAlgorithmsWarning:
    "This host accepts outdated RSA signatures with SHA-1 (ssh-rsa). Keep it only for old devices that accept nothing else.",
  interactiveShell: "Interactive shell (network devices)",
  interactiveShellHint:
    "For switches and routers whose CLI closes the connection for a remote command. AgentPier opens the console, types each line of a command after the prompt, answers pager prompts with a space and logs out. The output has no exit code.",
  legacyOn: "On",
  legacyOff: "Off",
  keyMissing: "The key of this host was deleted. Choose another key.",
  keyDeleted: "Key deleted",
  sftpTestHint:
    "An explicit test signs in and opens the remote folder. It changes nothing on the server.",
  sftpDeleteHint:
    "Delete this host? A saved password is deleted too; SSH keys stay available.",
  toolsReady: "SSH tools are ready for this session.",
  toolsStarting: "Waiting for the CLI to connect its SSH tools …",
  toolsReload: "Reload this conversation to enable SSH tools.",
  toolsReloadSandbox:
    "This session runs in a sandbox, which gets SSH tools only if it can reach an SSH access when it starts. Reload this conversation to enable SSH tools for the accesses assigned now.",
  toolsUnavailable: "SSH tools are unavailable for this session.",
  agentReady:
    "Plain ssh works in this session. Use the alias of a host for ssh, scp, sftp, rsync, git and tunnels.",
  agentTooOld:
    "This session cannot reach SSH hosts: AgentPier needs OpenSSH 8.9 or newer on this computer. Update OpenSSH, then restart AgentPier.",
  agentNoOpenSsh:
    "This session cannot reach SSH hosts: AgentPier finds no ssh on this computer or on the session's PATH. Install OpenSSH 8.9 or newer, then restart AgentPier.",
  agentFailed:
    "The SSH agent of this session could not be started, so plain ssh does not work here. Use Reload & resume; if that does not help, check the AgentPier log.",
  agentNotEligible: "Plain ssh is not available in this session.",
  agentNotEligibleSandbox:
    "Plain ssh is not available in this session: a sandboxed session gets it with its SSH tools, only if it can reach an SSH access when it starts. Newly assigned SSH accesses apply after a reload.",
  agentAliasLabel: (alias) => `ssh ${alias}`,
  agentSftpAliasLabel: (alias) => `sftp ${alias}`,
  agentSshConfig: (reason) =>
    `AgentPier left ~/.ssh/config unchanged: ${reason}. If ssh <alias> reports an unknown host, use ssh -F "$AGENTPIER_SSH_CONFIG" <alias>.`,
  agentSshConfigSession:
    'Bare ssh <alias> outside this session\'s own ssh does not know its aliases: ssh reported an error with them. Use ssh -F "$AGENTPIER_SSH_CONFIG" <alias> there.',
  agentSshConfigReasons: {
    link: "it is a link",
    notFile: "it is not a regular file",
    unreadable: "it cannot be read",
    damaged: "its AgentPier block is incomplete",
    path: "the path of the data folder cannot be written into it",
    write: "it could not be written",
    changed: "it changed while AgentPier wrote it",
    check: "ssh reported an error with the AgentPier block",
    other: "an unknown problem",
  },
  agentOpenConnections:
    "Removing an assignment blocks new connections at once. Connections and tunnels that are already open stay open until they close.",
  reload: "Reload & resume",
  unsaved: "Save your host selection before reloading.",
  advanced: "Advanced · manual connection commands",

  keys: "SSH keys",
  hosts: "Hosts",
  addKey: "Add SSH key",
  emptyKeys: "No SSH keys yet. Add a key before creating an SSH access.",
  selectKey: "Select a saved SSH key",
  keyFingerprint: "Key fingerprint",
  keyDeleteHint:
    "The private key is deleted from this computer. Servers that trust its public key keep it until you remove it there.",
  keyDeleteTitle: (name) => `Delete the SSH key ${name}?`,
  keyDeleteBlocked: (count) =>
    count === 1
      ? "Delete is off while an access uses this key. Give that access another key or delete it first."
      : `Delete is off while ${count} accesses use this key. Give them another key or delete them first.`,
  keyFirstForAccess:
    "An SSH access signs in with a key, and there is none yet. Add a key here; the access form opens next.",
  keyInUse: "Used by",
  keyUnused: "Not assigned to any host.",
  renameKeyHint:
    "The name can be changed. To use different key material, add another key.",

  title: "SSH accesses",
  // One SSH access, as the type of the add field in the session SSH dialog.
  grantType: "SSH access",
  description: "Connections and keys for your projects.",
  scope:
    "Assignments help target access within one OS user. They do not isolate processes or protect keys from other processes of that user.",
  revokeHint:
    "Removing an assignment blocks new helper connections. Existing SSH connections remain open.",
  backupHint: "SSH accesses and keys are excluded from backups.",
  add: "Add access",
  edit: "Edit",
  confirmDelete: "Delete now",
  deleteHint:
    "Delete this access? Its SSH key stays available. Existing connections remain open.",
  loading: "Loading SSH accesses …",
  empty: "No SSH accesses yet.",
  name: "Name",
  host: "Host",
  port: "Port",
  username: "Username",
  keyMode: "SSH key",
  generate: "Generate Ed25519 key",
  import: "Import private key",
  privateKey: "Unencrypted private SSH key",
  keyHint:
    "Only unencrypted keys are supported. Keys are stored locally with owner-only file permissions; passphrases are not stored.",
  scan: "Fetch host key",
  fingerprint: "Host fingerprint",
  verifyHint:
    "Compare this fingerprint with a trusted, independent source from your server operator before confirming.",
  confirmed: "I have independently verified the fingerprint with the server operator.",
  publicKey: "Public key",
  publicKeyHint:
    "Install this public key in the target user's ~/.ssh/authorized_keys on the server.",
  copyKey: "Copy public key",
  copyCommand: "Copy command",
  copied: "Copied",
  copyFailed: "Copy failed. Select and copy the text manually.",
  test: "Test connection",
  testHint:
    "An explicit test signs in and runs true, or on an interactive shell host waits for the prompt and logs out. Only an SSH error fails it, not a device that does not know true.",
  testOk: "Connection successful",
  testRejected: "Signed in successfully; the device rejected the test command true.",
  busy: "Please wait …",
  saved: "Saved",
  sessionSummary: "Choose the hosts your agent may use in this session.",
  sessionHint:
    "Select accesses and save. Ready SSH tools let your agent use the assigned hosts. Saving does not run a remote command.",
  commandHint: "Append a remote command to the copied connection command, for example:",
  command: "Connection command",
  launchHint:
    "Assign optional SSH accesses. After launch, open SSH accesses to check SSH tool readiness.",
  manage: "Manage SSH accesses",
  // The SSH key vault (SshVaultNotice.jsx, SshKeyCard.jsx) and the own-agent switch.
  vault: {
    title: "SSH key vault",
    summary: (logins, passwords, keys) =>
      `Key vault active · ${logins === 1 ? "1 login" : `${logins} logins`}, ${passwords === 1 ? "1 password" : `${passwords} passwords`}, ${keys === 1 ? "1 key" : `${keys} keys`}`,
    details: "Details",
    fileSummary:
      "Key vault not set up: sessions and agents can read keys, passwords and API tokens.",
    passwordFile: {
      attention:
        "The password could not be moved into the key vault. Restart AgentPier; if it stays a file, enter it again.",
      retry: "Restart AgentPier to move the password into the key vault.",
      noRelay:
        "The installed key vault does not hold SFTP passwords yet: run the setup command again.",
    },
    fileNotice:
      "Sessions and agents run as your user and can read these key files, saved SFTP passwords, email passwords and API tokens. The key vault keeps keys, SFTP passwords, email passwords and API tokens with a separate system user, so they can be used but not read.",
    setUp: "Set up vault",
    setupTitle: "Set up the SSH key vault",
    setupIntro:
      "Run this command in a terminal on the computer AgentPier runs on. It needs administrator rights (sudo).",
    setupCommand: "Setup command",
    setupRestart:
      "Afterwards, restart AgentPier. It then moves the keys, SFTP passwords, email passwords and API tokens into the vault.",
    setupRestarts:
      "The command then restarts AgentPier; running sessions keep going. After the restart, AgentPier moves the keys, SFTP passwords, email passwords and API tokens into the vault.",
    setupPreVault:
      "Keys that exist before then stay marked, because they were readable until then.",
    active:
      "Your SSH keys and SFTP passwords are in the key vault. Sessions and agents can use them but cannot read them.",
    activeKeysOnly:
      "Your SSH keys are in the key vault. Sessions and agents can use them but cannot read them.",
    ownAgentAdvice:
      "Sessions may still use your own SSH agent and every key it holds. To limit them to the keys in the vault, switch it off below.",
    unreachable:
      "The key vault service dev.agentpier.vault does not answer. SSH keys, SFTP passwords, email passwords and API tokens from the vault cannot be used until it runs again; AgentPier does not fall back to files.",
    updateNeeded:
      "The installed key vault is older than this AgentPier version needs. Until it is updated, email passwords and, with an even older vault, SFTP passwords or API tokens stay in files that sessions and agents can read.",
    updateAgain: "Run the setup command again, then restart AgentPier:",
    updateAgainRestarts:
      "Run the setup command again. It also restarts AgentPier, which moves the remaining files; running sessions keep going:",
    updateUnchecked:
      "The installed key vault is older than this AgentPier version and does not yet check who uses it. Until it is updated, sandboxed sessions can still use, not read, the SSH keys, passwords and API tokens in it: on Linux always, on macOS when the session may use the network. Run the setup command again:",
    reloadAfterSetup: "After the command has finished, reload this page.",
    accessKeyUnknown:
      "The key vault does not know this installation's access key, so it refuses every request. Run the setup command again:",
    accessKeyRefused:
      "The key vault refuses this installation's access key and with it every request. This happens when the key file was replaced: it was deleted and made anew, or a restored data directory or another installation's data directory was put in place of this one. Run the setup command again:",
    accessKeyUnusable: (folder, reason) =>
      `The access key file in ${folder} cannot be used (${reason}). A key vault that requires the access key refuses AgentPier's requests without it. The folder must belong to the user AgentPier runs as and have mode 700, the file key in it mode 600. If the file itself is damaged (wrong length, characters or file type), delete it: AgentPier makes a new one at its next check of the vault, and the setup command then registers it. Until the file can be used, the setup command does not help.`,
    passwordlessSudo:
      "Your user can run sudo without a password, so an agent could become root and read the vault. On this computer the vault does not protect the keys and passwords as intended.",
    keysNeedingAttention: (count) =>
      count === 1
        ? "1 key could not be moved into the vault and is still a file. It is marked “Needs attention”."
        : `${count} keys could not be moved into the vault and are still files. They are marked “Needs attention”.`,
    passwordsNeedingAttention: (count) =>
      count === 1
        ? "1 SFTP password is not in the key vault. Restart AgentPier to move it there; if it stays marked “Needs attention”, enter it again in its SFTP access."
        : `${count} SFTP passwords are not in the key vault. Restart AgentPier to move them there; if they stay marked “Needs attention”, enter them again in their SFTP accesses.`,
    tokensActive: (count) =>
      count === 1
        ? "1 API token (GitHub, Plane, Telegram bot, an agent's own Telegram bot, speech, web search, provider key, MCP server header or MCP OAuth login) is in the key vault. AgentPier can use it but cannot read it."
        : `${count} API tokens (GitHub, Plane, Telegram bots, agents' own Telegram bots, speech, web search, provider keys, MCP server headers, MCP OAuth logins) are in the key vault. AgentPier can use them but cannot read them.`,
    mailActive: (count) =>
      count === 1
        ? "1 email password is in the key vault. AgentPier can use it but cannot read it."
        : `${count} email passwords are in the key vault. AgentPier can use them but cannot read them.`,
    tokensNeedingAttention: (count) =>
      count === 1
        ? "1 API token is no longer in the key vault. Enter it again where it is used (GitHub connection, ticket connection, Telegram channel, an agent's own Telegram bot, speech settings, web search settings, provider connection, account or an MCP server)."
        : `${count} API tokens are no longer in the key vault. Enter them again where they are used (GitHub connection, ticket connection, Telegram channel, an agent's own Telegram bot, speech settings, web search settings, provider connection, account or an MCP server).`,
    tokensLeftAsFiles: (count) =>
      count === 1
        ? "1 API token is still a readable file."
        : `${count} API tokens are still readable files.`,
    tokensReason: {
      updateNeeded:
        "The installed key vault is too old for API tokens. Run the setup command again, then restart AgentPier.",
      noForwarder:
        "The key vault does not serve its connection for API tokens (see its log). After fixing that, restart AgentPier.",
      proxyOrCa:
        "AgentPier runs with a proxy or its own certificate authority, which the key vault does not support yet. API tokens stay files; tokens already in the vault may fail until the setting is removed or the vault is exported.",
      outsideLimits:
        "Some API tokens are too short or too long, or contain characters the key vault does not accept, so they stay files.",
      updateRecovery:
        "Telegram bot tokens stay files until the pending agent update is recovered.",
      loginRenewal:
        "MCP OAuth logins made before this version move into the key vault when they are next renewed, that is once they are used again. To move one now, log out and in again under Connections › MCP servers.",
      loginOwnReason:
        "An MCP OAuth login stays a file; its server under Connections › MCP servers names the reason.",
      retry: "Restart AgentPier to move API tokens into the key vault.",
    },
    noDownload:
      "The private key cannot be downloaded from the vault. To export all keys, passwords and API tokens back to files, an administrator runs the command under “Export keys, passwords and API tokens back to files” in the details of the key vault line above the tabs.",
    noDownloadNoCommand:
      "The private key cannot be downloaded from the vault. An administrator can export all keys, passwords and API tokens back to files.",
    exportTitle: "Export keys, passwords and API tokens back to files",
    exportIntro:
      "Moves every key, SFTP password, email password and API token of this AgentPier out of the vault, back into files your user can read. This ends the vault's protection: afterwards they are readable files again, sessions and agents can read them, and this AgentPier no longer uses the vault. Run it in a terminal on the computer AgentPier runs on; it needs administrator rights (sudo).",
    exportCommand: "Export command",
    preVault: "Created before the vault",
    preVaultHint:
      "This key was readable as a file before the vault took it over and may still exist in backups or snapshots. Replace it with a new key.",
    needsAttention: "Needs attention",
    needsAttentionHint: "This key could not be moved into the vault and is still a file.",
    ownAgentGroup: "SSH agent",
    ownAgentLabel: "Sessions may use my own SSH agent",
    ownAgentSub:
      "Sessions and the Craft builder can then use, but not read, every key your own ssh-agent holds, for any host; needed for example for Git over SSH with your personal key. Switching it off applies to sessions started afterwards.",
  },
};
