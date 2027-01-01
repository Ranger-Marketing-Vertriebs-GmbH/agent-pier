import { emptyInbox } from "../helpers/empty-inbox.js";
import { isModsRead, noMods } from "../helpers/mods-stub.js";
import { installation, notInstalledView } from "../helpers/devices-fixture.js";
import { systemStatusAnswer } from "../helpers/system-status-fixture.js";
import { baseURL } from "../helpers/browser.js";
import { installAgentFeedFake } from "../helpers/agent-feed-fake.js";
import {
  resolveDraftRoute,
  ROUTE_TOOLS,
} from "../../web/features/provider-connections/endpoint-routes.js";
import { runCountsAnswer } from "../helpers/run-counts.js";
import { noPreviews } from "../helpers/previews-fixture.js";
import { noViews } from "../helpers/views-fixture.js";
import { noBrowsers } from "../helpers/assistant-browser-fixture.js";
import { isChangesRead, noChanges } from "../helpers/session-changes-fixture.js";
const emptyUsage = {
  agentsEnabled: false,
  connections: {},
  chatgpt: {},
  mcpServers: {},
  webSearch: null,
  pdfModel: null,
  speech: null,
  cliAccounts: {},
};

export async function fixture(page, { account, session } = {}) {
  // Agent chats read their live feed from the routed history (agent-feed-fake.js).
  await installAgentFeedFake(page);
  const providers = [
    ...["openrouter", "zai", "zai-coding-plan"].map((id) => ({
      id,
      name: {
        openrouter: "OpenRouter",
        zai: "Z.ai API",
        "zai-coding-plan": "Z.ai Coding Plan",
      }[id],
      kind: "catalog",
      tools: ["codex", "claude", "opencode"],
    })),
    {
      id: "endpoint",
      name: "Custom endpoint",
      kind: "endpoint",
      tools: ["codex", "claude", "opencode"],
    },
  ];
  const router = {
    providerId: "openrouter",
    modelId: "z-ai/glm-5.3",
    label: "GLM 5.3",
    contextTokens: 1310720,
    routingContextTokens: 1048576,
    outputTokens: 262144,
    tools: ["codex", "claude", "opencode"],
    source: "https://openrouter.ai/api/v1/models",
    fetchedAt: "2026-09-06T10:00:00Z",
  };
  const catalogs = {
    openrouter: [
      router,
      {
        ...router,
        modelId: "example/unknown",
        label: "Unknown limits",
        contextTokens: null,
        routingContextTokens: null,
        outputTokens: null,
      },
    ],
    zai: [
      {
        ...router,
        providerId: "zai",
        modelId: "glm-5.3",
        contextTokens: 1000000,
        routingContextTokens: null,
        outputTokens: 131072,
        codexContextTokens: 1048576,
        source: "https://models.dev/api.json",
      },
    ],
  };
  catalogs["zai-coding-plan"] = catalogs.zai.map((model) => ({
    ...model,
    providerId: "zai-coding-plan",
  }));
  const state = {
    home: "/fixture",
    tools: providers[0].tools.map((id) => ({ id, name: id, installed: true })),
    accounts: account ? [account] : [],
    sessions: session ? [session] : [],
    providerConnections: [],
  };
  const controls = {
    state,
    catalogs,
    calls: [],
    usage: null,
    failRefresh: false,
    failCatalog: false,
    holdProvider: null,
    release: null,
    modelState: null,
    failConnection: false,
    // Connections agents use: changing them needs confirmRestart, as on the server.
    assistantConnections: new Set(),
    endpointProposal: {
      models: [
        {
          modelId: "qwen3:8b",
          label: "qwen3:8b",
          contextTokens: 40960,
          outputTokens: null,
          source: "detected",
          contextEdited: false,
        },
        {
          modelId: "llama3:8b",
          label: "llama3:8b",
          contextTokens: null,
          outputTokens: null,
          source: "detected",
          contextEdited: false,
          contextHint: 131072,
        },
      ],
      listed: true,
      protocols: { messages: "ok", responses: "unsupported", chatCompletions: "ok" },
      reasons: { responses: "notFound" },
      probeModelId: "qwen3:8b",
      warnings: ["ollamaContextUnknown"],
    },
  };
  await page.route("**/api/**", async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname,
      method = request.method();
    const body = method === "GET" ? null : request.postDataJSON();
    controls.calls.push({ path, method, body, tool: url.searchParams.get("tool") });
    if (method === "GET" && path === "/api/assistant-feature")
      return route.fulfill({ json: { enabled: false, error: null } });
    if (method === "GET" && path === "/api/assistant-runtime/updates")
      return route.fulfill({
        json: {
          phase: "idle",
          currentVersion: "2026.10.3",
          targetVersion: "2026.10.3",
          candidateReady: false,
          affectedAssistants: 0,
          blockers: [],
          diagnostic: null,
          recoveryRequired: false,
          busy: false,
        },
      });
    if (method === "GET" && path === "/api/assistant-workspace-catalog")
      return route.fulfill({ json: { projects: [], pipelines: [] } });
    if (method === "GET" && /^\/api\/assistants\/[^/]+\/access$/.test(path))
      return route.fulfill({
        json: {
          revision: 0,
          projectIds: [],
          pipelineIds: [],
          memoryWrite: false,
          autonomous: false,
          publish: false,
        },
      });
    if (method === "GET" && /^\/api\/assistants\/[^/]+\/actions$/.test(path))
      return route.fulfill({ json: { actions: [] } });
    // Agents › Runtime › Semantic memory search: off, the default.
    if (method === "GET" && path === "/api/assistant-semantic-memory")
      return route.fulfill({
        json: {
          available: true,
          enabled: false,
          state: "off",
          progress: null,
          failure: null,
          pending: false,
          revision: 1,
          model: { id: "embeddinggemma-300m-qat-q8_0", size: 328577056, termsUrl: "" },
        },
      });
    if (method === "GET" && path === "/api/assistant-dreaming")
      return route.fulfill({
        json: {
          revision: 1,
          enabled: false,
          hour: 3,
          timeZone: "UTC",
          hostDreams: false,
          withoutMemory: [],
        },
      });
    if (path === "/api/assistants")
      return route.fulfill({
        json: {
          assistants: [],
          conversations: [],
          models: [],
          policies: {},
          teamSettings: { revision: 0, hostMaxConcurrent: 8 },
        },
      });
    if (path === "/api/assistant-channels")
      return route.fulfill({ json: { channels: [] } });
    if (path === "/api/assistant-speech")
      return route.fulfill({
        json: { revision: 0, model: "nova-3", language: "auto", hasSecret: false },
      });
    // The voice for talk mode, without keys.
    if (path === "/api/assistant-speech/voice")
      return route.fulfill({
        json: {
          revision: 0,
          provider: "openai",
          openaiVoice: "coral",
          elevenlabsVoice: "JBFqnCBsd6RMkjVDRZzb",
          hasOpenaiKey: false,
          hasElevenlabsKey: false,
        },
      });
    // Talk mode is unavailable unless a spec sets it up (talk-mode.spec.js).
    if (path === "/api/assistant-talk")
      return route.fulfill({
        json: { available: false, reason: "voiceMissing", maxMinutes: 30, session: null },
      });
    // An agent without its own Telegram bot for other people.
    if (method === "GET" && path.startsWith("/api/assistant-telegram-senders/"))
      return route.fulfill({
        json: {
          assistantId: decodeURIComponent(path.split("/").pop()),
          bot: null,
          status: null,
          voice: false,
          shell: "off",
        },
      });
    if (method === "GET" && path === "/api/assistant-web-search")
      return route.fulfill({
        json: { revision: 0, provider: "duckduckgo", hasBraveKey: false, ready: true },
      });
    // Agenten › Laufzeit › Erweitert (empty) and the Vorlagen catalog (empty).
    if (method === "GET" && path === "/api/assistant-advanced-settings")
      return route.fulfill({
        json: {
          runtimes: [
            {
              id: "openclaw",
              name: "OpenClaw",
              shortName: "OpenClaw",
              process: "shared",
              enabled: true,
              running: true,
              version: null,
              qualified: true,
              agents: 0,
              own: [],
            },
          ],
          settings: [],
        },
      });
    if (method === "GET" && path === "/api/agency/templates")
      return route.fulfill({
        json: {
          items: [],
          categories: [],
          total: 0,
          page: 1,
          hasMore: false,
          revision: "0".repeat(40),
        },
      });
    if (method === "GET" && path === "/api/system-status/cleanup/dependencies")
      return route.fulfill({ json: { agents: [] } });
    if (method === "GET" && path === "/api/assistant-pdf-model")
      return route.fulfill({ json: { revision: 0, ready: false, reason: "notSet" } });
    if (method === "GET" && path === "/api/mcp-servers")
      return route.fulfill({ json: [] });
    if (method === "GET" && path === "/api/mcp-servers/cli-finds")
      return route.fulfill({ json: { finds: [], problems: [] } });
    // The wizard's Source card asks this; the live registry is never reached.
    if (method === "GET" && path === "/api/mcp-directory/status")
      return route.fulfill({
        json: { enabled: true, host: "registry.example.test", reachable: true },
      });
    if (path === "/api/assistant-model-accounts")
      return route.fulfill({ json: { accounts: [] } });
    if (path === "/api/assistant-runtime")
      return route.fulfill({ json: { availability: "disabled", sync: "stale" } });
    if (path === "/api/state") return route.fulfill({ json: state });
    if (path.endsWith("/opencode-copies")) return route.fulfill({ json: { copies: [] } });
    if (path === "/api/accounts/usage")
      return route.fulfill({ json: controls.usage ?? emptyUsage });
    if (path === "/api/pipeline-profiles")
      return route.fulfill({ json: { profiles: [] } });
    if (path === "/api/ssh-accesses") return route.fulfill({ json: { accesses: [] } });
    // Zugänge loads the SSH catalog and its usage and problem summaries.
    if (path === "/api/ssh-keys") return route.fulfill({ json: { keys: [] } });
    if (path === "/api/ssh-projects") return route.fulfill({ json: { projects: [] } });
    // The SSH key vault's state (the live topic ssh.vault) stays unknown here.
    if (path === "/api/ssh-vault")
      return route.fulfill({ status: 404, json: { error: "Not in this fixture" } });
    if (path === "/api/connections/usage")
      return route.fulfill({ json: controls.connectionUsage ?? null });
    if (path === "/api/connections/problems")
      return route.fulfill({ json: controls.connectionProblems ?? null });
    // The new-session dialog lists secrets once some exist.
    if (path === "/api/secrets") return route.fulfill({ json: { secrets: [] } });
    if (path === "/api/sandbox-profiles")
      return route.fulfill({ json: { available: false, profiles: [] } });
    if (path.startsWith("/api/provider-connections")) {
      if (method === "GET")
        return route.fulfill({ json: { connections: state.providerConnections } });
      if (path === "/api/provider-connections/test")
        return route.fulfill({ json: controls.endpointProposal });
      if (controls.failConnection)
        return route.fulfill({
          status: 409,
          json: { error: "Fixture connection conflict" },
        });
      const id = path.split("/").at(-1);
      if (
        ["PATCH", "DELETE"].includes(method) &&
        controls.assistantConnections.has(id) &&
        body?.confirmRestart !== true
      )
        return route.fulfill({
          status: 409,
          json: {
            code: "ASSISTANT_RESTART_REQUIRED",
            error: "Neustart bestätigen",
            ...(controls.assistantAffected && { affected: controls.assistantAffected }),
          },
        });
      if (method === "DELETE") {
        state.providerConnections = state.providerConnections.filter(
          (item) => item.id !== id,
        );
        return route.fulfill({ status: 204 });
      }
      const existing =
        method === "PATCH"
          ? state.providerConnections.find((item) => item.id === id)
          : {};
      const endpointBlock = body.endpoint || existing.endpoint;
      // Same rule as the server's toolRoutes/endpointTools (pinned by the parity test).
      const toolRoutes = endpointBlock
        ? Object.fromEntries(
            ROUTE_TOOLS.map((tool) => [tool, resolveDraftRoute(endpointBlock, tool)]),
          )
        : null;
      const connection = {
        ...existing,
        ...body,
        id: existing.id || "connection-one",
        hasSecret: body.removeApiKey ? false : Boolean(body.apiKey || existing.hasSecret),
        launchable:
          (body.providerId || existing.providerId) === "endpoint" ||
          (body.removeApiKey ? false : Boolean(body.apiKey || existing.hasSecret)),
        tools: toolRoutes
          ? ["codex", "claude", "opencode"].filter((tool) => toolRoutes[tool])
          : body.providerId === "openrouter" ||
              existing.providerId === "openrouter" ||
              (body.responsesAccess ?? existing.responsesAccess)
            ? ["codex", "claude", "opencode"]
            : ["claude", "opencode"],
        ...(toolRoutes ? { toolRoutes } : {}),
        createdAt: "2026-09-07T12:00:00Z",
        updatedAt: "2026-09-07T12:00:00Z",
      };
      delete connection.apiKey;
      delete connection.removeApiKey;
      delete connection.confirmRestart;
      state.providerConnections = [
        ...state.providerConnections.filter((item) => item.id !== connection.id),
        connection,
      ];
      return route.fulfill({ status: method === "POST" ? 201 : 200, json: connection });
    }
    if (path === "/api/sessions" && method === "POST") {
      const connection = state.providerConnections.find(
        (item) => item.id === body.providerConnectionId,
      );
      const created = {
        ...body,
        id: "created-session",
        status: "running",
        accountId: connection
          ? "internal-isolated-profile"
          : body.accountId || `local-${body.tool}`,
        ...(connection
          ? {
              access: {
                providerConnectionId: connection.id,
                providerConnectionName: connection.name,
                providerId: connection.providerId,
                providerModelId: body.providerModelId,
              },
            }
          : {}),
      };
      state.sessions.push(created);
      return route.fulfill({ json: created });
    }
    if (path === "/api/providers")
      return route.fulfill({ json: { providers, status: {} } });
    const catalog = /^\/api\/providers\/([^/]+)\/(models|refresh)$/.exec(path);
    if (catalog) {
      if (catalog[2] === "models" && controls.failCatalog)
        return route.fulfill({
          status: 502,
          json: { error: "Fixture catalog unavailable" },
        });
      if (catalog[2] === "refresh" && controls.failRefresh)
        return route.fulfill({
          status: 502,
          json: { error: "Fixture catalog unavailable" },
        });
      if (controls.holdProvider === catalog[1])
        await new Promise((resolve) => {
          controls.release = resolve;
        });
      return route.fulfill({
        json: {
          models: catalogs[catalog[1]],
          status: {
            source: catalog[2] === "refresh" ? "remote" : "bundled",
            stale: catalog[2] !== "refresh",
            fetchedAt: "2026-09-06T10:00:00Z",
            error: null,
          },
        },
      });
    }
    if (path.startsWith("/api/accounts") && ["POST", "PATCH"].includes(method)) {
      const current =
        method === "PATCH" ? state.accounts.find((a) => path.endsWith(a.id)) : {};
      if (
        method === "PATCH" &&
        state.sessions.some(
          (item) => item.accountId === current.id && item.status === "running",
        ) &&
        (body.apiKey || body.removeApiKey || Object.hasOwn(body, "provider"))
      )
        return route.fulfill({
          status: 409,
          json: { error: "Stop before changing provider credentials." },
        });
      const next = {
        ...current,
        ...body,
        id: current.id || "provider-account",
        kind: "managed",
        hasSecret: body.removeApiKey ? false : Boolean(body.apiKey || current.hasSecret),
      };
      delete next.apiKey;
      delete next.removeApiKey;
      if (next.provider === null) delete next.provider;
      state.accounts = [next];
      return route.fulfill({ json: next });
    }
    // The composers ask once whether they can offer dictation (dictation.spec.js).
    if (path === "/api/dictation")
      return route.fulfill({
        json: { available: false, reason: "notConfigured", autoSend: false },
      });
    if (path.endsWith("/chat"))
      return route.fulfill({ json: { availability: "ready", messages: [], tasks: [] } });
    if (path.endsWith("/models/cancel")) {
      controls.modelState = { ...controls.modelState, picker: null, pending: false };
      return route.fulfill({ json: controls.modelState });
    }
    if (path.endsWith("/models"))
      return route.fulfill({
        json: {
          ...controls.modelState,
          currentModel: "native-confirmed-model",
          picker: null,
          pending: false,
          configuration: session?.provider,
          modelChangeRequiresRestart: true,
          ...controls.modelState,
        },
      });
    if (path.endsWith("/auth-status"))
      return route.fulfill({ json: { state: "unknown" } });
    if (path.endsWith("/input"))
      return route.fulfill({
        json: { deliveryId: body.deliveryId, status: "handed-off" },
      });
    if (/\/sessions\/[^/]+\/github$/.test(path))
      return route.fulfill({ json: { configured: true, hosts: [], remote: null } });
    if (isChangesRead(path)) return route.fulfill({ json: noChanges });
    const status = systemStatusAnswer(path);
    if (status) return route.fulfill({ json: status });
    // Creating an agent offers it to a restricted user; fixtures have none.
    if (path === "/api/users" && method === "GET") return route.fulfill({ json: [] });
    // An agent chat lists its chats (AGENTPIER-181); fixtures that pass it on have none.
    if (/^\/api\/assistants\/[^/]+\/chats$/.test(path) && method === "GET")
      return route.fulfill({ json: [] });
    // The Menü hints and the settings summary rows; nothing to report here.
    if (path === "/api/pipeline-active-runs" && method === "GET")
      return route.fulfill({ json: { runs: [] } });
    if (path === "/api/pipeline-runs" && method === "GET")
      return route.fulfill({ json: { runs: [], total: 0, page: 1, pageSize: 20 } });
    if (path === "/api/pipeline-run-counts" && method === "GET")
      return route.fulfill({ json: runCountsAnswer([]) });
    if (path === "/api/settings/summary" && method === "GET")
      return route.fulfill({ json: { access: {}, operations: {} } });
    // Connections counts the email accounts; fixtures have none.
    if (path === "/api/mail/accounts" && method === "GET")
      return route.fulfill({ json: { accounts: [], presets: {} } });
    // ... and its Plane connections (Ticket sources); fixtures have none.
    if (path === "/api/ticket-connections" && method === "GET")
      return route.fulfill({ json: { connections: [] } });
    // The start page follows the live `inbox` topic; nothing waits here.
    if (path === "/api/inbox" && method === "GET")
      return route.fulfill({
        json: emptyInbox,
      });
    if (path === "/api/assistant-runtime/updates" && method === "GET")
      return route.fulfill({ status: 404, json: { error: "Not in this fixture" } });
    // The runtime list with Hermes Agent's install state (its specs mock it; the
    // live topic `runtimes`): a server without it.
    if (path === "/api/assistant-runtimes" && method === "GET")
      return route.fulfill({ status: 404, json: { error: "Not in this fixture" } });
    // An agent's plain ssh status (agent.ssh-agent); fixture agents have no hosts,
    // which shows no block.
    if (/^\/api\/assistants\/[^/]+\/ssh-agent$/.test(path) && method === "GET")
      return route.fulfill({ json: { state: "unavailable", reason: "no-hosts" } });
    // An agent chat reads its pinboard (agent.pinboard); fixture agents pinned nothing.
    if (/^\/api\/assistants\/[^/]+\/pinboard$/.test(path) && method === "GET")
      return route.fulfill({ json: { lists: [], fresh: 0 } });
    // Agent chats and session views list their previews; fixtures have none.
    if (path === "/api/previews" && method === "GET")
      return route.fulfill({ json: noPreviews });
    // Wide pages follow the split views; fixtures have none.
    if (path === "/api/views" && method === "GET")
      return route.fulfill({ json: noViews });
    // The Devices page shows the state of the Android devices installation.
    if (path === "/api/devices/installation" && method === "GET")
      return route.fulfill({ json: installation() });
    // Session views, the new-session dialog and the search ask whether this host
    // offers devices to sessions; fixtures have none.
    if (path === "/api/devices" && method === "GET")
      return route.fulfill({ json: notInstalledView() });
    // ... and follow the browsers for coding sessions; fixtures have none.
    if (path === "/api/browsers" && method === "GET")
      return route.fulfill({ json: noBrowsers });
    if (isModsRead(method, path)) return route.fulfill({ json: noMods });
    throw new Error(`Unexpected provider fixture request: ${method} ${path}`);
  });
  await page.routeWebSocket("**/terminal", (socket) =>
    socket.send(JSON.stringify({ type: "status", status: "running" })),
  );
  return controls;
}

export async function createForm(page, tool = "codex", controls) {
  controls.state.accounts = [
    {
      id: "legacy-gateway",
      name: "Gateway account",
      tool,
      kind: "managed",
      hasSecret: false,
      provider: { id: "zai-coding-plan", modelId: "legacy-model" },
    },
  ];
  await page.goto(baseURL + "/coding/clis?tab=accounts");
  await page
    .locator(".accounts-hub")
    .getByRole("link", { name: /^Gateway account/ })
    .click();
  await page.getByLabel("API-Anbieter", { exact: true }).waitFor();
}
