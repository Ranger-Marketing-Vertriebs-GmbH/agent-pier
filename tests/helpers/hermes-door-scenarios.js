import { desiredAgent } from "../../server/features/assistants/agent-desired-state.js";
import { compileHome } from "../../server/features/assistants/runtimes/hermes/hermes-config/home.js";
import { goldenText } from "./hermes-golden-scenarios.js";

// Hermes homes in file mode with every part that names a model connection: the
// agent's model, Mixture of Agents advisors, the PDF fallback and Perplexity web
// search, each shaped as assistant-models.js resolves it in file mode (with `kind`).
// tests/unit/hermes-config-door.test.js compares them byte for byte with
// tests/fixtures/hermes-door-golden/, captured before the model door reached Hermes.

const workspace = "/golden/assistants/workspaces/ap-a1";
const connection = { url: "http://127.0.0.1:9", token: "bridge-fixture-token" };
const openRouterUrl = "https://openrouter.ai/api/v1";

const openRouter = (modelId, apiKey, input = ["text"]) => ({
  baseUrl: openRouterUrl,
  api: "openai-completions",
  apiKey,
  models: [{ id: modelId, name: modelId, input }],
});
const endpoint = (host, modelId, apiKey, extra = {}) => ({
  baseUrl: `https://${host}.example.test/v1`,
  api: "openai-completions",
  ...(apiKey && { apiKey }),
  models: [{ id: modelId, name: modelId, contextWindow: 64000, input: ["text"] }],
  ...extra,
});
const azure = (modelId, apiKey) =>
  endpoint("azure", modelId, apiKey, {
    authHeader: false,
    headers: { authorization: "", "api-key": apiKey },
  });
const lease = (connectionId, provider, kind) => ({
  ref: `ap-${connectionId}/${provider.models[0].id}`,
  providerId: `ap-${connectionId}`,
  provider,
  agentRuntime: undefined,
  kind,
});
const option = (connectionId, provider) => ({
  connectionId,
  modelId: provider.models[0].id,
  ref: `ap-${connectionId}/${provider.models[0].id}`,
  providerId: `ap-${connectionId}`,
  provider,
  display: { connection: connectionId, model: provider.models[0].id },
});
const profile = (advisors) => ({
  id: "a1",
  name: "Agent a1",
  runtimeAgentId: "ap-a1",
  runtime: "hermes",
  revision: 1,
  model: { connectionId: "c-main", modelId: "main" },
  capabilities: { memory: true, webSearch: true, webFetch: true, readPdfs: true },
  runtimeOptions: { hermes: { mixture: { advisors } } },
});
const advisors = [
  { connectionId: "c-or", modelId: "vendor/advisor" },
  { connectionId: "c-lab", modelId: "lab-model" },
];
const advisorConnections = [
  option("c-or", openRouter("vendor/advisor", "sk-or-advisor-fixture")),
  option("c-lab", endpoint("lab", "lab-model", "sk-lab-fixture")),
];
const perplexity = { search: { provider: "perplexity", key: "sk-or-search-fixture" } };
// The service door of the scenarios with a service key in the key vault, as in
// tests/helpers/openclaw-golden-scenarios.js: a synthetic access token (one repeated
// letter) and a fixed loopback port.
const DOOR_TOKEN = "T".repeat(43);
const serviceDoor = (service) => `http://127.0.0.1:9/svc/${service}`;

export const hermesDoorScenarios = {
  // OpenRouter model aggregating two advisors, a PDF fallback on an Azure-style key
  // header, Perplexity search through OpenRouter.
  "openrouter-model": () => ({
    agent: desiredAgent(profile(advisors), {
      model: lease(
        "c-main",
        openRouter("vendor/main", "sk-or-main-fixture"),
        "openrouter",
      ),
      optionConnections: advisorConnections,
    }),
    pdfFallback: {
      provider: azure("reader", "sk-azure-reader-fixture"),
      images: true,
      id: "c-reader\nreader",
    },
    web: perplexity,
  }),
  // A Bearer endpoint model with advisors and an OpenRouter PDF fallback.
  "endpoint-model": () => ({
    agent: desiredAgent(profile(advisors), {
      model: lease("c-main", endpoint("main", "main", "sk-main-fixture"), "endpoint"),
      optionConnections: advisorConnections,
    }),
    pdfFallback: {
      provider: openRouter("vendor/reader", "sk-or-reader-fixture", ["text", "image"]),
      images: true,
      id: "c-reader\nvendor/reader",
    },
    web: perplexity,
  }),
  // An Azure-style key header model on Responses: no mixture, the PDF fallback keyless.
  "responses-model": () => ({
    agent: desiredAgent(profile([]), {
      model: lease(
        "c-main",
        { ...azure("main", "sk-azure-main-fixture"), api: "openai-responses" },
        "endpoint",
      ),
      optionConnections: [],
    }),
    pdfFallback: {
      provider: endpoint("local", "reader", undefined),
      images: false,
      id: "c-local\nreader",
    },
    web: perplexity,
  }),
  // The agent's own bot and the Deepgram key in the key vault (telegram-senders-own.js
  // ownBotRead): the agent's door values, on an OpenRouter model whose key is a file.
  "telegram-door-bot": () => ({
    agent: desiredAgent(
      { ...profile([]), shell: "off", capabilities: { memory: true } },
      {
        model: lease(
          "c-main",
          openRouter("vendor/main", "sk-or-main-fixture"),
          "openrouter",
        ),
        optionConnections: [],
        channelBot: {
          token: ["7000000001", DOOR_TOKEN].join(":"),
          tokenRevision: 2,
          people: ["100"],
          speech: {
            apiKey: DOOR_TOKEN,
            model: "nova-3",
            language: "de",
            baseUrl: `${serviceDoor("deepgram")}/v1`,
          },
          apiRoot: serviceDoor("telegram"),
        },
      },
    ),
    web: undefined,
  }),
  // The Brave key in the key vault (WebSearchSettings.resolve(holder)): AgentPier's
  // own Brave backend at the agent's door.
  "brave-door-search": () => ({
    agent: desiredAgent(
      { ...profile([]), capabilities: { memory: true, webSearch: true, webFetch: true } },
      {
        model: lease(
          "c-main",
          openRouter("vendor/main", "sk-or-main-fixture"),
          "openrouter",
        ),
        optionConnections: [],
      },
    ),
    web: {
      search: {
        provider: "brave",
        key: DOOR_TOKEN,
        baseUrl: serviceDoor("brave"),
        vault: true,
        requiresPlugin: true,
      },
      ddgs: false,
    },
  }),
};

/** The home a scenario compiles to over `existing` (`{ "config.yaml", ".env" }`). */
export function compileDoorScenario(scenario, existing = {}) {
  const { agent, pdfFallback, web } = scenario;
  return compileHome(agent, { workspace, connection, pdfFallback, web, existing });
}

const tools = "plugins/agentpier-team/tools.json";

/**
 * goldenText of what of `home` names a model connection: .env, config.yaml, the web
 * plugin and the pdf tool's entry of the team plugin's tools.json (`pdf.json`).
 */
export const doorText = (home) =>
  goldenText({
    ...home,
    files: {
      ".env": home.files[".env"] ?? "",
      "config.yaml": home.files["config.yaml"] ?? "",
      "pdf.json": `${JSON.stringify(JSON.parse(home.files[tools] || "{}").pdf ?? null, null, 2)}\n`,
      "plugins/agentpier-web/__init__.py":
        home.files["plugins/agentpier-web/__init__.py"] ?? "",
    },
  });
