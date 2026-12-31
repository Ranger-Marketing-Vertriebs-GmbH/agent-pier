// Pure data: this file is bundled into the web app, so it imports nothing.
const definition = {
  id: "claude",
  name: "Claude Code",
  shortName: "Claude",
  docsUrl: "https://code.claude.com/docs/en/setup",
  npmPackage: "@anthropic-ai/claude-code",
  nativeInstaller: {
    url: "https://claude.ai/install.sh",
    shell: "/bin/bash",
    args: [],
    directory: ".local/bin",
  },
  updateArgs: ["update"],
  minVersion: "2.1.340",
  // Unpacks a native library when a feature needs it (server/lib/unpack-folder.js).
  bunBinary: true,
  launchModes: {
    default: [],
    auto: ["--permission-mode", "auto"],
    bypass: ["--dangerously-skip-permissions"],
  },
  defaultLaunchMode: "auto",
  unattendedModes: ["bypass"],
  unattendedArgs: ["bypassPermissions"],
  accountArgs: [],
  loginArgs: [],
  authStatusArgs: ["auth", "status", "--json"],
  apiKeyEnv: "ANTHROPIC_API_KEY",
  resumeArgs: (sessionId) => ["--resume", sessionId],
  // Arguments that pin the native session id to AgentPier's own at launch, or null.
  sessionIdArgs: (sessionId) => ["--session-id", sessionId],
  // The CLI's own operating-system sandbox mode for an attachment grant, or null.
  nativeSandbox: null,
  // How the chat shows one AskUserQuestion question.
  questionView: (q) => ({
    multiple: q.multiSelect === true,
    allowOther: true,
    previews: true,
    notes: true,
  }),
  configFormat: "json",
  // The file a binding from Connections › MCP servers writes: the built-in local
  // profile, i.e. the owner's own home configuration that every account shares.
  mcpHomeConfig: "~/.claude.json",
  protocol: "messages",
  capabilities: {
    accountTransfer: true,
    transcriptCleanup: true,
    storageCleanup: true,
    mcpOAuth: false,
    imagePaste: true,
    mcpSse: true,
    endpointSdkRouting: false,
    endpointToolSearch: true,
    mcpStdioCwd: false,
    requestHandoff: true,
    hookTrust: false,
    keychainCredentials: true,
    // AgentPier keeps copies of its data the owner can delete (OpenCode 1 data).
    dataCopies: false,
    transcriptIndex: false,
    npmPlugins: false,
    hostRegistration: false,
    clearResetsBinding: false,
    typedCommandArguments: true,
    planLimits: true,
  },
  mcpLoginCommand: () => "/mcp",
  mcpSetup: ({ quoted }) => ({
    steps: [
      {
        id: "add",
        value: `claude mcp add --transport http --scope user agentpier ${quoted}`,
        kind: "command",
      },
      { id: "login", value: "/mcp", kind: "command" },
      {
        id: "check",
        value: "claude mcp get agentpier\nclaude mcp list",
        kind: "command",
      },
      {
        id: "remove",
        value: "claude mcp remove --scope user agentpier",
        kind: "command",
      },
    ],
  }),
  pipeline: {
    permissionModes: [
      "default",
      "manual",
      "acceptEdits",
      "plan",
      "auto",
      "dontAsk",
      "bypassPermissions",
    ],
  },
};

export default definition;
