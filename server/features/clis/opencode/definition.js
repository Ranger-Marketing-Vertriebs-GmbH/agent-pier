// Pure data: this file is bundled into the web app, so it imports nothing.

// How each one-shot command AgentPier runs avoids OpenCode's per-user background
// service: a command that talks to a server gets a private one with `--standalone`.
// `plugin add` and `upgrade` talk to none and refuse the flag (docs/cli-updates.md).
export const oneShot = {
  authStatus: ["--standalone", "auth", "list", "--format", "json"],
  login: ["--standalone", "auth", "login"],
  sessionList: ["--standalone", "session", "list", "--format", "json"],
  run: (args) => ["run", "--standalone", "--format", "json", ...args],
  pluginAdd: (source) => ["plugin", "add", source],
  upgrade: ["upgrade", "--method", "curl"],
};

/** The server one read of stored sessions gets (read-server.js), never `--service`. */
export const readServerArgs = [
  "serve",
  "--stdio",
  "--hostname",
  "127.0.0.1",
  "--port",
  "0",
];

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
  updateArgs: oneShot.upgrade,
  minVersion: "2.7.0",
  // OpenCode 1 is not started at all, also when AgentPier did not install it. A
  // managed one is updated by rerunning the installer, as its `upgrade` stays on 1.x.
  unsupportedBelow: "2.0.0",
  // Unpacks native libraries when it starts (server/lib/unpack-folder.js).
  bunBinary: true,
  launchModes: { default: [], auto: ["--auto"] },
  defaultLaunchMode: "auto",
  unattendedModes: ["auto"],
  unattendedArgs: ["--auto"],
  accountArgs: [],
  loginArgs: oneShot.login,
  authStatusArgs: oneShot.authStatus,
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
  // The key by which an MCP entry turns itself off, besides `enabled: false`.
  mcpDisabledKey: "disabled",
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
    mcpSse: false,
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
  // `mcp auth` works on a private server. `mcp list` and `mcp logout` there ask before
  // that server has read the configuration, so they stay on the background service.
  mcpLoginCommand: (name) => `opencode mcp auth ${name} --standalone`,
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
      {
        id: "login",
        value: "opencode mcp auth agentpier --standalone",
        kind: "command",
      },
      {
        id: "check",
        value: "opencode mcp list",
        kind: "command",
        note: "opencodeCheckNote",
      },
      {
        id: "remove",
        value: "opencode mcp logout agentpier",
        kind: "command",
        note: "opencodeLogoutNote",
      },
    ],
    removeNote: "opencodeRemove",
  }),
  pipeline: { permissionModes: ["ask", "auto"] },
};

export default definition;
