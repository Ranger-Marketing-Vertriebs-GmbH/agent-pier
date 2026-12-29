// Pure data: this file is bundled into the web app, so it imports nothing.
const definition = {
  id: "opencode",
  name: "OpenCode",
  shortName: "OpenCode",
  docsUrl: "https://opencode.ai/docs/",
  npmPackage: "@opencode/cli",
  nativeInstaller: {
    url: "https://opencode.ai/v2/install",
    shell: "/bin/bash",
    args: ["--no-modify-path"],
    directory: ".opencode/bin",
  },
  updateArgs: ["upgrade", "--method", "curl"],
  minVersion: "2.7.0",
  launchModes: { default: [], auto: ["--auto"] },
  defaultLaunchMode: "auto",
  unattendedModes: ["auto"],
  unattendedArgs: ["--auto"],
  accountArgs: [],
  loginArgs: ["auth", "login"],
  authStatusArgs: ["auth", "list"],
  apiKeyEnv: "OPENAI_API_KEY",
  resumeArgs: (sessionId) => ["--session", sessionId],
  // Arguments that pin the native session id at launch (binding.js `pinnedId`), or null.
  sessionIdArgs: (sessionId) => ["--session", sessionId],
  // The CLI's own operating-system sandbox mode for an attachment grant, or null.
  nativeSandbox: null,
  // How the chat shows one OpenCode question.
  questionView: (q) => ({
    multiple: q.multiple === true,
    allowOther: q.custom !== false,
    previews: false,
    notes: false,
  }),
  configFormat: "jsonc",
  // OpenCode 2 keeps the MCP servers in `mcp.servers` (mcp-section.js).
  mcpServersKey: "servers",
  // The file a binding from Connections › MCP servers writes: the built-in local
  // profile, i.e. the owner's own home configuration that every account shares.
  mcpHomeConfig: "~/.config/opencode/opencode.json",
  protocol: "chatCompletions",
  capabilities: {
    accountTransfer: false,
    transcriptCleanup: false,
    storageCleanup: false,
    mcpOAuth: false,
    imagePaste: false,
    mcpSse: true,
    endpointSdkRouting: true,
    endpointToolSearch: false,
    mcpStdioCwd: true,
    requestHandoff: false,
    hookTrust: false,
    keychainCredentials: false,
    // AgentPier keeps copies of its data the owner can delete (OpenCode 1 data).
    dataCopies: true,
    transcriptIndex: false,
    npmPlugins: true,
    hostRegistration: true,
    clearResetsBinding: false,
    typedCommandArguments: false,
  },
  mcpLoginCommand: (name) => `opencode mcp auth ${name}`,
  mcpSetup: ({ endpoint }) => ({
    steps: [
      {
        id: "add",
        value: JSON.stringify(
          {
            $schema: "https://opencode.ai/config.json",
            mcp: {
              servers: {
                agentpier: { type: "remote", url: endpoint, disabled: false },
              },
            },
          },
          null,
          2,
        ),
        kind: "config",
      },
      { id: "login", value: "opencode mcp auth agentpier", kind: "command" },
      { id: "check", value: "opencode mcp list", kind: "command" },
      { id: "remove", value: "opencode mcp logout agentpier", kind: "command" },
    ],
    removeNote: "opencodeRemove",
  }),
  pipeline: { permissionModes: ["ask", "auto"] },
};

export default definition;
