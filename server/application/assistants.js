import { EventEmitter } from "node:events";
import path from "node:path";
import { readJSON } from "../lib/storage.js";
import { serverMessages } from "../lib/i18n/de.js";
import {
  ASSISTANT_STORAGE_UNSAFE,
  assistantStorageProblem,
  readAssistantFeature,
  writeAssistantFeature,
} from "../features/assistants/assistant-feature.js";
import { connectAssistantServices, constructAssistantGraph } from "./assistant-graph.js";
import { recoverAssistantServices } from "./assistant-recovery.js";
import {
  agentHostSets,
  hostOf,
  ownProcess,
} from "../features/assistants/runtimes/runtime-for.js";
import { assistantProblem } from "../features/assistants/assistant-validation.js";
import { connectAgentSecrets } from "../features/secrets/agent-secrets.js";
import {
  connectAgentShellSsh,
  startRefreshMs,
  within,
} from "./agent-ssh-shell-wiring.js";
import { connectSkillCatalog } from "./skill-catalog-wiring.js";
import { connectSemanticMemory } from "./semantic-memory-wiring.js";
import { AgentPinboard } from "../features/assistants/agent-pinboard.js";
import { AgentCards } from "../features/assistants/agent-cards.js";
import { AgentUsage } from "../features/assistants/agent-usage.js";
import { agentUsageChanged } from "../features/assistants/live-usage-topics.js";
import { chatgptLoginChanged } from "../features/assistants/live-login-topics.js";
import {
  agentActionsChanged,
  agentMemoryChanged,
  agentWikiChanged,
  agentChannelsChanged,
  agentPinboardChanged,
  followReminderWrites,
} from "../features/assistants/live-topics.js";

/** Every service the assistant subsystem contributes; all are null while it is dormant. */
export const assistantServiceNames = [
  "assistantRuntime",
  "assistants",
  "assistantTeams",
  "assistantModelAccounts",
  "assistantModelLogin",
  "assistantSpeech",
  "assistantWebSearch",
  "assistantPdfModel",
  "assistantDreamingSettings",
  "assistantDreaming",
  "assistantSemanticMemory",
  "assistantMcpServers",
  "assistantChannels",
  "assistantMemory",
  "assistantReminders",
  "assistantRoutines",
  "assistantWorkflows",
  "assistantUpdates",
  "assistantProviderSynchronization",
  "assistantWebTools",
  "assistantAdvancedConfig",
  "assistantMcpChanges",
  "assistantMcpOAuth",
  "assistantTelegramSenders",
  // Granted secrets delivered to agent workspaces (agent-secrets.js).
  "assistantAgentSecrets",
  // Each agent's own SSH agent for plain ssh in its shell (agent-ssh-shell.js).
  "assistantAgentSsh",
  // Skills the owner adds for agents (skill-catalog-wiring.js).
  "assistantSkillCatalog",
  // The loopback proxy to AgentPier's logins (model-logins/runtime-proxy.js): the
  // host's runtimeProxy (runtime-proxy-wiring.js) while agents run.
  "assistantRuntimeProxy",
];

/**
 * Constructs every assistant service, then connects them in one step. A failure in
 * either phase releases what construction already opened before it is reported.
 */
export function createAssistantServices(options) {
  const created = {};
  try {
    const graph = connectAssistantServices(constructAssistantGraph(options, created));
    // Bot tokens and service keys follow the vault's enrollment (vault-token-wiring.js).
    const tokens = options.sshVault?.tokenBackend;
    if (tokens)
      graph.assistantChannels.store.tokens =
        graph.assistantSpeech.voice.tokens =
        graph.assistantWebSearch.tokens =
          tokens;
    graph.assistantAgentSecrets = connectAgentSecrets(options.secrets, graph);
    graph.assistantAgentSsh = created.agentSsh = connectAgentShellSsh(options, graph);
    graph.assistantSkillCatalog = connectSkillCatalog(graph);
    graph.assistantSemanticMemory = created.semanticMemory = connectSemanticMemory(
      graph,
      () => options.live,
    );
    // Every change of a ChatGPT sign-in reaches its live topic (services.live).
    graph.assistantModelLogin.onChange = () => chatgptLoginChanged(options.live);
    // The agent detail topics and the update status (live-topics.js).
    graph.assistantWorkflows.onChange = (ids) => agentActionsChanged(options.live, ids);
    graph.assistantChannels.onChange = (assistantId) =>
      agentChannelsChanged(options.live, assistantId);
    graph.assistantUpdates.onChange = () => options.live?.invalidate("runtime.updates");
    followReminderWrites(graph.assistantReminders, () => options.live);
    followReminderWrites(graph.assistantRoutines, () => options.live);
    // A night an agent dreamed by itself (runtime-services.js agentDreams) shows on
    // the memory view.
    if (graph.assistants.agentDreams)
      graph.assistants.agentDreams.onChange = (id) =>
        agentMemoryChanged(options.live, id);
    // A wiki tool call of an agent's turn shows on its wiki page (agent-wiki.js).
    graph.assistants.onWikiChange = (id) => agentWikiChanged(options.live, id);
    // What the agents' sessions used (agent-usage.js); a run's end reads it anew.
    graph.assistants.usage = new AgentUsage(graph.assistants);
    graph.assistants.onUsageChange = (conversation) =>
      agentUsageChanged(options.live, graph.assistants.usage, conversation);
    // The agents' pinboards (agentpier_pinboard), on the shares of the connected graph.
    graph.assistants.pinboard = new AgentPinboard({
      assistants: graph.assistants,
      onChange: (id) => agentPinboardChanged(options.live, id),
    });
    // Agents' interactive cards in their chats (agentpier_card); every write signals
    // the chat, whose live feed carries the cards (conversation-feeds.js).
    graph.assistants.cards = new AgentCards({ assistants: graph.assistants });
    return Object.fromEntries(assistantServiceNames.map((name) => [name, graph[name]]));
  } catch (error) {
    // The host's proxy stays; the ChatGPT route of the failed graph goes with it.
    options.runtimeProxy?.route("chatgpt", null);
    // Unconnected services are not closed through AssistantService; close each one
    // directly, one after another, so no two closes share a database.
    const closers = [
      // Its listeners on the process-wide SSH catalog go first; folders stay.
      created.agentSsh,
      created.workflows,
      created.bridge,
      created.teams,
      created.webSearch,
      created.pdfModel,
      created.dreaming,
      created.semanticMemory,
      created.mcpServers,
      created.channels,
      created.speech,
      created.assistants || created.store,
      created.chatgptVault,
      // Only a proxy of the graph's own; the host's stays.
      created.runtimeProxy,
    ].filter(Boolean);
    let released = Promise.resolve();
    for (const service of closers)
      released = released.then(() => service.close()).catch(() => {});
    Object.defineProperty(error, "released", { value: released });
    throw error;
  }
}
export function startAssistantServices(
  {
    config,
    assistants,
    assistantUpdates,
    assistantRuntime,
    assistantChannels,
    assistantDreaming,
    assistantAgentSecrets,
    assistantAgentSsh,
  },
  { stageInBackground = (options) => hostOf(assistantRuntime).stageUpdate(options) } = {},
) {
  if (!assistants) return;
  if (assistants.maintenance || assistantUpdates?.status().recoveryRequired) return;
  // Files follow the stored grants and secrets from the start (agent-secrets.js).
  assistantAgentSecrets?.syncAll().catch(() => {});
  // Agents' SSH sockets listen again at their stored paths (agent-ssh-shell.js); the
  // Gateway starts once that refresh settled, or after startRefreshMs, so its compile
  // names their exec PATH entries. Later changes reach each agent's next turn apply.
  const sshReady = assistantAgentSsh
    ? within(assistantAgentSsh.refresh(), startRefreshMs)
    : null;
  assistantChannels.start();
  // MEMORY.md copies before each night's dreaming run (dreaming-backups.js).
  assistantDreaming?.backups.start();
  // Asked again after the wait: the owner may have switched the runtime off, the
  // feature may be released (its SSH adapter closed) or in maintenance meanwhile.
  const startable = () =>
    !assistantAgentSsh?.closed &&
    !assistants.maintenance &&
    !assistantUpdates?.status().recoveryRequired &&
    readJSON(path.join(assistantRuntime.paths.root, "settings.json"), {}).enabled;
  const run = () => {
    if (startable())
      hostOf(assistantRuntime)
        .start()
        .catch(() => {});
  };
  if (sshReady) sshReady.then(run);
  else run();
  // Agents on hosts of their own (Hermes's process sets) run while their runtime is
  // enabled and installed, independent of the shared host's switch (hermes-fleet.js).
  const startOwn = () => {
    if (assistantAgentSsh?.closed || assistants.maintenance || assistants.closed) return;
    const agents = assistants.store?.listAssistants?.() || [];
    if (agents.some(ownProcess))
      for (const hosts of agentHostSets(assistantRuntime))
        hosts.startAll(agents).catch(() => {});
  };
  if (sshReady) sshReady.then(startOwn);
  else startOwn();
  // After an AgentPier update, the runtime it ships is prepared without blocking start.
  stageInBackground({ dataDir: config.dataDir });
}

function failureCode(error) {
  return error?.code === ASSISTANT_STORAGE_UNSAFE ||
    [
      serverMessages.operations.unsafeDatabaseDirectory,
      serverMessages.operations.unsafeDatabaseFile,
    ].includes(error?.message)
    ? ASSISTANT_STORAGE_UNSAFE
    : "ASSISTANT_INITIALIZATION_FAILED";
}
/**
 * Owns the opt-in switch. Assistant services exist only while the feature is enabled,
 * and a construction failure is recorded as a stable code instead of stopping AgentPier.
 */
export function createAssistantFeature(services) {
  const { dataDir } = services.config;
  const initial = readAssistantFeature(dataDir);
  let enabled = initial.enabled;
  let error = initial.error;
  let listening = false;
  let recovered = false;
  let queue = Promise.resolve();
  // "started" once the agent services exist after being switched on, "stopped" once
  // they are gone after being switched off.
  const events = new EventEmitter();
  for (const name of assistantServiceNames) services[name] = null;
  const fail = (cause) => {
    error = failureCode(cause);
    // Only the stable code is logged; storage errors can carry private paths.
    console.error(`AgentPier could not start assistants: ${error}`);
  };
  const release = async () => {
    const {
      assistants,
      assistantChannels,
      assistantSpeech,
      assistantWebSearch,
      assistantPdfModel,
      assistantDreamingSettings,
      assistantDreaming,
      assistantSemanticMemory,
      assistantMcpServers,
      assistantMcpOAuth,
      assistantAgentSecrets,
      assistantAgentSsh,
      assistantSkillCatalog,
      assistantModelAccounts,
      assistantRuntimeProxy,
    } = services;
    recovered = false;
    // One refresher per login: a vault of a released graph never renews again.
    assistantModelAccounts?.close();
    assistantModelAccounts?.vault?.close();
    // The host's proxy keeps listening (its MCP route serves the CLIs too); only the
    // ChatGPT route goes. A graph's own proxy (no host proxy) closes.
    services.runtimeProxy?.route("chatgpt", null);
    if (assistantRuntimeProxy !== services.runtimeProxy)
      await assistantRuntimeProxy?.close().catch(() => {});
    // Its queued syncs stop and a running one settles before the stores close.
    await assistantAgentSecrets?.close();
    // Sockets close; folders and tokens stay for the next start (disable removes them).
    await assistantAgentSsh?.close().catch(() => {});
    for (const name of assistantServiceNames) services[name] = null;
    // Aborts catalog downloads and waits for a running install.
    await assistantSkillCatalog?.close().catch(() => {});
    await assistantChannels?.close().catch(() => {});
    // The server's speech connection stays open for dictation; only a private one closes.
    try {
      if (assistantSpeech !== services.speech) assistantSpeech?.close();
    } catch {}
    try {
      assistantWebSearch?.close();
    } catch {}
    try {
      assistantPdfModel?.close();
    } catch {}
    assistantDreaming?.backups.stop();
    assistantMcpOAuth?.close();
    // The core store stays open for the central list; only a private one is closed.
    try {
      if (assistantMcpServers !== services.mcpServers) assistantMcpServers?.close();
    } catch {}
    // No forget CLI outlives the switch-off (chat-removal.js); queued ones run at the
    // next Gateway start (offline-commands.js).
    await assistants?.dreamingForgets;
    await assistants?.offlineCommands?.close();
    // A model download or an index rebuild stops; the next start recovers it.
    await assistantSemanticMemory?.close().catch(() => {});
    try {
      assistantDreamingSettings?.close();
    } catch {}
    await assistants?.close().catch(() => {});
    // The Gateway is gone: an embedding server it left behind ends too.
    await assistantSemanticMemory?.retire();
  };
  const create = () => {
    if (!enabled || error || services.assistants) return;
    try {
      Object.assign(services, createAssistantServices(services));
    } catch (cause) {
      fail(cause);
    }
  };
  const connect = async () => {
    if (!services.assistants || recovered) return;
    recovered = true;
    try {
      await recoverAssistantServices(services);
    } catch (cause) {
      fail(cause);
      await release();
    }
  };
  const start = () => {
    if (!listening || !services.assistants) return;
    try {
      startAssistantServices(services);
    } catch (cause) {
      fail(cause);
    }
  };
  const serialized = (fn) => {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  };
  const state = () => ({ enabled, error });
  create();
  return {
    get enabled() {
      return enabled;
    },
    get error() {
      return error;
    },
    state,
    events,
    connect: () => serialized(connect),
    start() {
      listening = true;
      start();
    },
    enable: () =>
      serialized(async () => {
        writeAssistantFeature(dataDir, { enabled: true });
        enabled = true;
        if (!services.assistants) {
          error = assistantStorageProblem(dataDir);
          create();
          await connect();
          start();
          if (services.assistants) events.emit("started");
        }
        return state();
      }),
    disable: () =>
      serialized(async () => {
        // Interrupting a runtime update would leave it for recovery, and a provider
        // change holds the Gateway in maintenance; let either finish first.
        if (
          services.assistantUpdates?.status().busy ||
          services.assistantProviderSynchronization?.changing
        )
          throw assistantProblem("active", 409);
        writeAssistantFeature(dataDir, { enabled: false });
        enabled = false;
        // Switched off: every agent's SSH socket, folder and token goes.
        await services.assistantAgentSsh?.discardAll().catch(() => {});
        await release();
        error = assistantStorageProblem(dataDir);
        events.emit("stopped");
        return state();
      }),
    close: () => serialized(release),
  };
}
