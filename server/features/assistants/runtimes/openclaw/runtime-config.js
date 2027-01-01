import path from "node:path";
import { randomBytes } from "node:crypto";
import { proxyEnvironment } from "../../../../lib/proxy-environment.js";
import { readJSON, writePrivate } from "../../../../lib/storage.js";
import { relocateRuntimeState } from "./state-relocation.js";
import {
  guardGatedTools,
  memberTeamTools,
  memoryTools,
  questionTools,
  recallTools,
} from "../../native-capabilities.js";
import { agentEntry, modelDefaultKeys } from "./openclaw-config/agent-entry.js";
import { hardenedDefaults, withheldPlugins } from "./openclaw-config/locked-core.js";
import { applyOverrides } from "./openclaw-config/overrides.js";
import { applyShell, shellSections, withoutShell } from "./openclaw-config/shell.js";
import { dreamingSection } from "./openclaw-config/dreaming.js";
import { applyMcp, mcpSections } from "./openclaw-config/mcp-servers.js";
import {
  applyLearning,
  hostLearns,
  stampWorkshopLayout,
} from "./openclaw-config/skill-learning.js";
import { applyMemoryWiki, hostWiki } from "./openclaw-config/memory-wiki.js";
import {
  applySemanticMemory,
  semanticMemorySections,
} from "./openclaw-config/semantic-memory.js";
import {
  applyTelegram,
  configuredAgents,
  telegramSections,
} from "./openclaw-config/telegram-senders.js";
import { isDesiredState } from "../../agent-desired-state.js";
import { asDesiredState } from "./openclaw-config/desired-agents.js";
import {
  applyWebTools,
  webToolsAvailability,
  webToolsSections,
} from "./openclaw-config/web-tools.js";

export const teamTools = [
  "session_status",
  "agentpier_team_propose",
  "agentpier_team_status",
  "agentpier_team_stop",
  "agentpier_team_members",
  "agentpier_team_ask",
  "agentpier_team_delegate",
  "agentpier_team_cancel",
  "agentpier_team_groups",
  "agentpier_team_group_delegate",
  "agentpier_team_archive",
  "agentpier_team_grant",
  "agentpier_team_member_update",
  "agentpier_team_member_summarise",
  "agentpier_team_models",
  "agentpier_team_member_routine",
  "agentpier_team_promote",
  "agentpier_team_templates",
  // Members' own; each agent's entry decides who holds them (profileTools).
  ...memberTeamTools,
];

/**
 * The global `tools.allow` of a native team Gateway before applyWebTools and applyMcp
 * append their tools. Live MCP applies start from the same list.
 */
export const nativeTools = [
  ...teamTools,
  ...memoryTools,
  // An agent's own earlier chats, read only; each entry decides who holds them.
  ...recallTools,
  "agentpier_reminder",
  "agentpier_routine",
  "agentpier_workspace",
  "agentpier_ssh",
  "agentpier_share_file",
  "agentpier_pinboard",
  "agentpier_card",
  "agentpier_goal",
  "agentpier_hook",
  "agentpier_ssh_access",
  "agentpier_coding_session",
  "agentpier_mail",
  "agentpier_project",
  "agentpier_preview",
  "agentpier_craft",
  "agentpier_device",
  // OpenClaw's own question to the owner (native-capabilities.js questionTools).
  ...questionTools,
];

/**
 * Removes an agent's (`tools.codeMode`) or a model's (`models.<ref>.codeMode`) own
 * Code Mode activation from an agent entry or `agents.defaults`; OpenClaw ranks both
 * above the global `tools.codeMode` that AgentPier compiles off.
 */
function withoutCodeMode(owner) {
  if (owner?.tools && typeof owner.tools === "object") delete owner.tools.codeMode;
  for (const model of Object.values(owner?.models || {}))
    if (model && typeof model === "object") delete model.codeMode;
}

function freshDefaults(paths) {
  const hardened = hardenedDefaults();
  return {
    agents: {
      defaults: { workspace: paths.workspaces, skipBootstrap: true },
      entries: { main: {} },
    },
    channels: hardened.channels,
    browser: hardened.browser,
    cron: { enabled: false },
    plugins: { slots: { memory: "none" } },
    skills: {},
    tools: { allow: ["session_status"] },
    discovery: hardened.discovery,
    telemetry: hardened.telemetry,
    update: hardened.update,
  };
}

/**
 * OpenClaw 2026.10 refuses to start with the legacy roster shapes that 2026.9.x still
 * migrated in memory: an `agents.list` array, or a boolean `default` marker on an
 * entry. Both now need `openclaw doctor --fix`. This writes the canonical shape that
 * 2026.9.9's own `agents.create` persists: keyed `agents.entries` without markers,
 * and a roster of two or more agents with explicit ownership whose system and talk
 * surfaces stay with the former default agent. Configurations already canonical pass
 * through unchanged.
 */
export function canonicalAgentRoster(config) {
  const agents = config.agents;
  if (!agents || typeof agents !== "object") return config;
  if (Array.isArray(agents.list)) {
    if (
      !agents.entries ||
      typeof agents.entries !== "object" ||
      Array.isArray(agents.entries)
    )
      agents.entries = Object.fromEntries(
        agents.list
          .filter((entry) => entry && typeof entry.id === "string" && entry.id)
          .map(({ id, ...entry }) => [id, entry]),
      );
    delete agents.list;
  }
  const entries = Object.entries(agents.entries || {});
  const marked = entries.find(([, entry]) => entry?.default === true)?.[0];
  for (const [, entry] of entries)
    if (entry && typeof entry.default === "boolean") delete entry.default;
  if (entries.length > 1 && agents.ownership === undefined) {
    const owner = marked || "main";
    agents.ownership = "explicit";
    agents.defaults = {
      ...agents.defaults,
      systemAgent: { agentId: owner, ...agents.defaults?.systemAgent },
    };
    config.talk = { agentId: owner, ...config.talk };
  }
  return config;
}

/**
 * A Gateway start's openclaw.json from AgentPier's desired state (`desired`,
 * agent-desired-state.js: the agents and the host's team plugin, native tools, web
 * tools, MCP servers, Telegram bots, dreaming and semantic memory search) and this start's own facts: the
 * file it starts from, paths, port, token, the owner's overrides, maintenance, TLS,
 * the owner's login PATH (`shell`) and skill shadows. Pure: the same inputs and
 * runtime state always yield the same configuration. Without `desired`, `teams`,
 * `webTools`, `mcp` and `telegram` are the stores' reads it is built from.
 */
export function compileOpenClawConfig({
  existing,
  paths,
  port,
  token,
  desired,
  teams,
  overrides = [],
  runtime: { maintenance = false } = {},
  tls,
  // { search, browser, searchPlugins }; see openclaw-config/web-tools.js.
  webTools,
  // { pathPrepend }: the owner's login PATH for agents with shell; see exec-shell.js.
  shell,
  // { servers, bindings, secrets }; see mcp-servers/mcp-inputs.js readMcpInputs.
  mcp,
  // { accounts, speech }; see assistant-channels/telegram-inputs.js.
  telegram,
  // { [runtimeAgentId]: names } assigned skills a same-named skill would replace.
  skillShadows = {},
}) {
  const state = isDesiredState(desired)
    ? desired
    : asDesiredState({ ...teams, webTools, mcp, telegram });
  const { agents, host } = state;
  const { plugin, native } = host.team;
  const config = canonicalAgentRoster(
    applyOverrides(existing || freshDefaults(paths), overrides),
  );
  // Paths are this installation's; a restored or copied configuration cannot pick them.
  config.agents = {
    ...config.agents,
    defaults: { ...config.agents?.defaults, workspace: paths.workspaces },
  };
  const hardened = hardenedDefaults();
  config.channels = hardened.channels;
  // Assigned outright: a stale browser block must not survive a disabled capability.
  // applyWebTools sets the verified block when an agent uses an available browser.
  config.browser = hardened.browser;
  config.discovery = hardened.discovery;
  config.telemetry = hardened.telemetry;
  config.update = hardened.update;
  // No bundled allow list: OpenClaw reads an empty one as "none"; without one every
  // bundled skill passes. The agents' own lists are the gate (agents.defaults.skills
  // below, agentEntry).
  const { allowBundled: _unset, ...skills } = config.skills || {};
  config.skills = skills;
  // Compiler-owned, never from overrides: the only extra skill root is AgentPier's
  // catalog; each agent's own list decides which of its skills it sees.
  config.skills.load = { extraDirs: [paths.catalogSkills], watch: true };
  // OpenClaw retired its heartbeat monitor in 2026.11.6 and refuses to start while a
  // configuration names it (AgentPier's check-ins are its own routines,
  // native-heartbeats.js): removed from the defaults and every agent.
  delete config.agents.defaults.heartbeat;
  for (const entry of Object.values(config.agents.entries || config.agents.list || {}))
    if (entry && typeof entry === "object") delete entry.heartbeat;
  // Compiler-owned: only applyWebTools sets the image model, while an agent creates
  // images and a ChatGPT account is ready; a stale one would keep the tool offered.
  if (config.agents.defaults.mediaModels) {
    const { image: _image, ...media } = config.agents.defaults.mediaModels;
    if (Object.keys(media).length) config.agents.defaults.mediaModels = media;
    else delete config.agents.defaults.mediaModels;
  }
  // Compiler-owned: only the start's provider preparation writes the PDF model (the
  // owner's fallback or a placeholder) while the start offers pdf (pdf-policy.js).
  delete config.agents.defaults.pdfModel;
  // Compiler-owned: an MCP server could run host commands. Only applyMcp writes it,
  // from the servers bound to eligible agents.
  delete config.mcp;
  // Likewise `secrets` and `env`: AgentPier never writes them and they are locked.
  delete config.secrets;
  delete config.env;
  const enabled = !!plugin;
  // Without a mode the gateway host runs exec in "full"; "deny" is the default every
  // agent without its own override gets (openclaw-config/shell.js).
  // Session tools reach only the calling agent's own sessions; OpenClaw's default
  // "all" would let one agent read another's transcripts. Under "agent" a session of
  // another agent id is refused even to the session that spawned it, so a lead never
  // reads its members' sessions (recallTools, native-capabilities.js).
  // Code Mode stays off: OpenClaw 2026.10 engages it while `codeMode` is absent ("auto")
  // for catalog-preferred models such as ChatGPT's. The model then sees only `exec` and
  // `wait`, and a tool called from the cell returns only its `details`, never its text
  // content: a browser snapshot's page structure and the text results of AgentPier's
  // own tools would not reach the model.
  // Tool search runs in directory mode: the model gets a compact directory of tool
  // names plus tool_search, tool_describe and dispatch_action, while the core file
  // tools, `message` and tools marked `catalogMode: "direct-only"` stay visible. An
  // exact call of a listed tool is loaded and runs through the same hooks, and
  // dispatch_action returns the tool's text, so a browser snapshot still reaches the
  // model. It cuts a lead's first request from about 21k to 8k prompt tokens; the
  // plain "tools" mode (OpenClaw's default while the key is absent) left small models
  // unable to find their tools.
  config.tools = {
    allow: enabled ? teamTools : ["session_status"],
    toolSearch: { mode: "directory" },
    codeMode: false,
    exec: { mode: "deny" },
    sessions: { visibility: "agent" },
  };
  // Only a profile compiled below can regain shell grants; no agent or model setting
  // turns Code Mode back on, as OpenClaw lets either outrank `tools.codeMode`.
  withoutCodeMode(config.agents.defaults);
  for (const entry of Object.values(config.agents.entries || config.agents.list || {})) {
    withoutShell(entry);
    withoutCodeMode(entry);
  }
  config.plugins = {
    slots: { memory: "none" },
    entries: withheldPlugins(),
    ...(enabled
      ? {
          // The allow list is restrictive: OpenClaw offers only the provider logins
          // of plugins it lists, so the ChatGPT device-code sign-in needs `openai`.
          allow: ["agentpier-teams", "openai"],
          load: { paths: [plugin.directory] },
          entries: {
            ...withheldPlugins(),
            "agentpier-teams": {
              enabled: true,
              // The plugin reads each run's model input to know which background
              // commands a completion run reports (team-plugin/exec-processes.js).
              hooks: { allowConversationAccess: true },
              // The plugin classifies absolute write targets below this root.
              config: { ...plugin.connection, workspaces: paths.workspaces },
              // Its chat title method runs on the asking agent's own model
              // (team-plugin/chat-title.js); no other model or login can be chosen.
              llm: { allowAgentIdOverride: true },
            },
          },
        }
      : {}),
  };
  // Skill Workshop's plugin layout (skill-learning.js): no built-in section, and
  // policies marked as written for it.
  stampWorkshopLayout(config);
  // The agents' own bots, compiled below; their agents lose the session tools.
  const telegramCompiled = telegramSections({
    profiles: agents,
    telegram: enabled && native ? host.telegram : undefined,
    agents: configuredAgents(config),
  });
  if (enabled && native) {
    // memory and Skill Workshop are written only here; otherwise they stay inert
    // (memory slot "none", cron off).
    config.plugins.slots.memory = "memory-core";
    config.plugins.allow.push("memory-core");
    config.plugins.entries["memory-core"] = {
      enabled: true,
      // Only for a runtime that still dreams (openclaw-config/dreaming.js).
      ...(host.dreaming && { config: { dreaming: dreamingSection(host.dreaming) } }),
    };
    config.memory = {
      search: {
        enabled: false,
        provider: "none",
        sources: ["memory"],
        rememberAcrossConversations: false,
      },
    };
    config.tools.allow = [...nativeTools];
    config.tools.fs = { workspaceOnly: true };
    config.cron = {
      enabled: true,
      webhookToken: native.token,
      webhookSsrfPolicy: { allowedHostnames: ["127.0.0.1"] },
    };
    // Unused or unavailable web capabilities leave every section as above.
    applyWebTools(
      config,
      webToolsSections({ profiles: agents, webTools: host.webTools, port }),
    );
    applyShell(config, shellSections({ profiles: agents }));
    // Without bindings to usable servers nothing is added.
    const mcpServers = mcpSections({ profiles: agents, ...host.mcp });
    applyMcp(config, mcpServers);
    // Enabling cron must not also opt agents into automatic skill maintenance: the
    // review mode is "off" unless an agent learns its own skills, and only such an
    // agent holds the tool (openclaw-config/skill-learning.js).
    // An agent whose bot for other people this start runs never learns.
    const senderFacing = (agent) => !!telegramCompiled.accounts[agent.runtimeAgentId];
    applyLearning(config, hostLearns(agents, { senderFacing }));
    // The memory wiki's plugin and tools, only while an agent keeps a wiki.
    applyMemoryWiki(config, hostWiki(agents, { senderFacing }));
    const available = webToolsAvailability(host.webTools);
    const entries = config.agents.entries || config.agents.list;
    for (const [key, entry] of Object.entries(entries || {})) {
      delete entry.skills;
      // A fresh Gateway has not proven its tool guard yet; no profile keeps writes or
      // the browser.
      if (Array.isArray(entry.tools?.allow))
        entry.tools.allow = entry.tools.allow.filter((t) => !guardGatedTools.includes(t));
      const profile = agents.find((a) => a.runtimeAgentId === (entry.id || key));
      // OpenClaw's own `main` agent is no AgentPier agent: it never inherits the global
      // list, which offers every available web tool (web-tools.js).
      if (!profile && (entry.id || key) === "main")
        entry.tools = { ...entry.tools, allow: ["session_status"] };
      if (!profile) continue;
      // Assigning keeps a key the compiled entry leaves out: a thinking level or fast
      // mode the agent no longer sets goes here.
      for (const name of modelDefaultKeys) delete entry[name];
      Object.assign(
        entry,
        agentEntry(entry, profile, {
          teamsReady: true,
          nativeReady: true,
          guardProven: false,
          available,
          // An agent with GitHub access and shell starts with its GitHub folder,
          // then its SSH agent's bin/ (agent-ssh-shell.js).
          pathPrepend: [...profile.shell.pathPrepend, ...(shell?.pathPrepend || [])],
          mcpTools: mcpServers.agentTools[profile.runtimeAgentId],
          senderFacing: !!telegramCompiled.accounts[profile.runtimeAgentId],
          ssh: profile.ssh,
          shadowedSkills: skillShadows[profile.runtimeAgentId],
        }),
      );
    }
  }
  // Memory search by local embeddings while the owner's setting is on and usable
  // (openclaw-config/semantic-memory.js); otherwise keyword search, and a provider
  // entry an earlier start wrote is removed.
  applySemanticMemory(
    config,
    enabled && native
      ? semanticMemorySections({ semanticMemory: host.semanticMemory, port })
      : null,
  );
  // Only the native team start compiles the agents' own bots; any other start, and
  // every start without bots, removes what an earlier one wrote.
  applyTelegram(config, telegramCompiled);
  // Every AgentPier chat is a dashboard session, and OpenClaw archives those after 7
  // idle days; an archived session takes no turn. AgentPier keeps archive state for
  // its chats itself (agent-chats.js), so that trigger stays off. `pruneAfter` and
  // `maxEntries` stay: pinning keeps the chats out of them (runtimes/openclaw/native-chat-archive.js).
  // Cold transcript storage stays off: since 2026.11.13 it is on by default and moves
  // transcripts inactive for 30 days into `.jsonl.zst` files beside SQLite, which
  // AgentPier's chat deletion (agent-chats.js, assistant-gateway.md "Deleting a
  // chat") does not know. Compiled on every start, before the Gateway runs.
  config.session = {
    ...config.session,
    maintenance: {
      ...config.session?.maintenance,
      archiveDashboardAfter: false,
      coldStorage: { enabled: false },
    },
  };
  config.cron = { ...config.cron, enabled: !!(enabled && native && !maintenance) };
  // No skills for an agent without its own list: OpenClaw reads agents.defaults.skills
  // `[]` as "none" and agentEntry writes each eligible profile's bundled and catalog
  // skills.
  // Workspace skill folders would load model-written text as instructions.
  config.agents.defaults = { ...config.agents.defaults, skills: [] };
  // Reserve room for parent conversations as well as the host's member slots.
  config.agents.defaults.maxConcurrent = enabled ? host.team.maxConcurrent + 8 : 8;
  // Warnings only: routine records can carry conversation context. OpenClaw rotates
  // its own file at the same 10 MiB bound AgentPier applies to the console log.
  config.logging = {
    ...config.logging,
    file: path.join(paths.logs, "openclaw.log"),
    level: "warn",
    consoleLevel: "warn",
    maxFileBytes: 10 * 1024 * 1024,
  };
  // Never export or trace prompt and tool content.
  config.diagnostics = {
    ...config.diagnostics,
    flags: [],
    otel: { ...config.diagnostics?.otel, enabled: false, captureContent: false },
    cacheTrace: { enabled: false },
  };
  config.gateway = {
    ...config.gateway,
    mode: "local",
    bind: "loopback",
    port,
    auth: { mode: "token", token },
    controlUi: { enabled: false },
    // OpenClaw enables an operator terminal by default: a host shell for admin clients.
    terminal: { enabled: false },
    tailscale: { mode: "off" },
    reload: { mode: "hybrid" },
    // Loopback WSS with an AgentPier-issued certificate the client pins.
    ...(tls && {
      tls: {
        enabled: true,
        autoGenerate: false,
        certPath: tls.certPath,
        keyPath: tls.keyPath,
      },
    }),
  };
  return config;
}

/**
 * Compiles and writes this start's openclaw.json; resolves its Gateway token.
 * `desired` is AgentPier's desired state (or, as compileOpenClawConfig takes them,
 * the stores' reads with `webTools`, `mcp` and `telegram`).
 */
export function prepareRuntimeConfig(
  paths,
  port,
  desired,
  {
    maintenance = false,
    tls,
    overrides = [],
    webTools,
    shell,
    mcp,
    telegram,
    // Read from disk by the caller (runtime-supervisor.js, skill-shadows.js). This
    // module stays free of third-party imports: the installer's dependency checks
    // load it through runtime-install.js before node_modules exists.
    skillShadows,
  } = {},
) {
  // A data directory restored or moved elsewhere: its state names this folder first.
  relocateRuntimeState(paths, readJSON(paths.config, null));
  const existing = readJSON(paths.config, null);
  const token = existing?.gateway?.auth?.token || randomBytes(32).toString("hex");
  writePrivate(
    paths.config,
    compileOpenClawConfig({
      existing,
      paths,
      port,
      token,
      desired,
      teams: desired,
      overrides,
      runtime: { maintenance },
      tls,
      webTools,
      shell,
      mcp,
      telegram,
      skillShadows,
    }),
  );
  return token;
}

/**
 * The Gateway's `PATH`: the runtime's own Node first, then the owner's login PATH
 * that exec already receives as `tools.exec.pathPrepend` (exec-shell.js), then the
 * system directories. OpenClaw checks a skill's required programs on this PATH, so
 * without the owner's directories Homebrew tools such as `gh` count as missing and
 * the skill does not load. Absolute directories only, without duplicates, path
 * delimiters or NUL characters.
 */
export function gatewayPath(nodePath, pathPrepend = []) {
  const directories = [];
  for (const directory of [path.dirname(nodePath), ...pathPrepend, "/usr/bin", "/bin"])
    if (
      path.isAbsolute(directory) &&
      !directory.includes(path.delimiter) &&
      !directory.includes("\0") &&
      !directories.includes(directory)
    )
      directories.push(directory);
  return directories.join(path.delimiter);
}

/**
 * The Gateway's process environment. `shell` is the exec shell wrapper
 * (exec-shell.js) and `pathPrepend` the owner's login PATH (see gatewayPath); exec
 * children inherit this environment, so the Gateway token is not in it: the Gateway
 * reads it from gateway.auth.token and AgentPier's client holds its own copy.
 */
export function runtimeEnvironment(
  paths,
  nodePath,
  parent = process.env,
  { shell, pathPrepend } = {},
) {
  return {
    ...proxyEnvironment(parent),
    PATH: gatewayPath(nodePath, pathPrepend),
    HOME: paths.home,
    TMPDIR: paths.tmp,
    LANG: "en_US.UTF-8",
    OPENCLAW_STATE_DIR: paths.state,
    OPENCLAW_CONFIG_PATH: paths.config,
    OPENCLAW_DISABLE_BONJOUR: "1",
    OPENCLAW_EXEC_SHELL_SNAPSHOT: "0",
    OPENCLAW_NO_RESPAWN: "1",
    OPENCLAW_NO_AUTO_UPDATE: "1",
    DO_NOT_TRACK: "1",
    // A test run's marker (scripts/test-runner.mjs): its sweep finds a Gateway that
    // outlived its test. Never set outside test runs.
    ...(parent.AGENTPIER_TEST_RUN && { AGENTPIER_TEST_RUN: parent.AGENTPIER_TEST_RUN }),
    ...(shell && { SHELL: shell }),
    // A visible agent browser opens on the owner's display; without one OpenClaw
    // launches it headless (browser-detection.js hasDisplay).
    ...displayEnvironment(parent),
  };
}
const displayVariables = ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"];
/** The display variables of `parent` that are set, for the Gateway's browsers. */
export const displayEnvironment = (parent = process.env) =>
  Object.fromEntries(
    displayVariables
      .filter((name) => typeof parent[name] === "string" && parent[name])
      .map((name) => [name, parent[name]]),
  );
export { proxyEnvironment, proxyVariables } from "../../../../lib/proxy-environment.js";
