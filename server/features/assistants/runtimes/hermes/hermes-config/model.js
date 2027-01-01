import { agentPierPoolSource } from "./home-merge.js";
import { withLoopbackNoProxy } from "../../../../providers/adapter-launch.js";

// An agent's model connection (agent-desired-state.js `model`: { ref, providerId,
// provider, agentRuntime }) as Hermes's `model` section and the secrets its .env
// holds. Verified against Hermes v1.1.2: hermes_cli/runtime_provider_custom.py
// (`model.key_env` for a bare `provider: custom` route), hermes_cli/config.py
// (`${VAR}` references in config values), cli-config.yaml.example (`model.default`,
// `base_url`, `api_mode`, `context_length`, `extra_headers`).

// The secret of a custom OpenAI-compatible endpoint. Hermes strips every
// `AUXILIARY_<NAME>_API_KEY` from the shell, execute_code and every other child it
// spawns (terminal_backends/local_env_policy.py `_is_hermes_internal_secret`), and
// reads one only for its known auxiliary tasks (hermes_cli/cli_config_load.py), so
// the agent's own commands never see the key. A free name such as
// `AGENTPIER_API_KEY` would reach them.
export const endpointKeyEnv = "AUXILIARY_AGENTPIER_API_KEY";
// OpenRouter's own key name, which Hermes's provider reads and strips alike.
export const openRouterKeyEnv = "OPENROUTER_API_KEY";
// The Codex backend URL Hermes's openai-codex provider uses instead of chatgpt.com
// (hermes_cli/runtime_provider.py `_pool_entry_mode_and_url`: it wins over every
// credential's own URL, also on a credential rotation, agent/credential_pool/entries.py
// `runtime_base_url`).
export const codexBaseEnv = "HERMES_CODEX_BASE_URL";
// Every .env name the compiler owns: a connection that no longer needs one removes it.
export const modelEnvNames = Object.freeze([
  endpointKeyEnv,
  openRouterKeyEnv,
  codexBaseEnv,
]);

export const openRouterUrl = "https://openrouter.ai/api/v1";

/**
 * Whether a connection's provider is OpenRouter: the lease's `kind`
 * (assistant-models.js), since in vault mode its URL is the loopback model door;
 * a provider without a kind is told by OpenRouter's URL.
 */
export const isOpenRouter = (kind, provider) =>
  kind === "openrouter" || provider?.baseUrl === openRouterUrl;

/**
 * Whether `url` is the loopback model door (providers/model-key-slots.js doorUrl),
 * which a provider calls in vault mode with the agent's access token, or the service
 * door's Telegram, Deepgram or Brave route (assistants/service-access.js).
 */
export function isDoorUrl(url) {
  try {
    const { protocol, hostname, port, pathname } = new URL(url);
    return (
      protocol === "http:" &&
      hostname === "127.0.0.1" &&
      (/^\/model\/[ac]-/.test(pathname) ||
        (!!port && /^\/svc\/(?:telegram|deepgram|brave)(?:\/|$)/.test(pathname)))
    );
  } catch {
    return false;
  }
}

/**
 * The Hermes provider of a `model` section whose hosted API is reached through a
 * loopback address of AgentPier: a ChatGPT login behind the model proxy, OpenRouter
 * behind the model door (vault mode). Null for every other route: what a custom
 * endpoint's door leads to may itself be a local server.
 */
export function hostedBehindLoopback(section) {
  if (section?.provider === "openai-codex") return section.provider;
  return section?.provider === "openrouter" && isDoorUrl(section.base_url)
    ? section.provider
    : null;
}

const noProxyNames = ["NO_PROXY", "no_proxy"];
const proxyNames = new Set(["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]);
const loopback = "127.0.0.1,localhost";
const envEntry = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/;
// The hosts of a NO_PROXY value AgentPier can write back, loopback left out.
const hostsOf = (value) =>
  (value || "")
    .split(",")
    .map((host) => host.trim())
    .filter((host) => /^[^\s'"\\]+$/.test(host) && !loopback.split(",").includes(host));

/**
 * The NO_PROXY and no_proxy lines of a home's .env (`existing`), `{ owned, values }`
 * for home-merge.js mergeEnv. The agent's process already keeps loopback outside the
 * host's proxy (hermes-environment.js proxyEnvironment); only a proxy the .env sets
 * itself (HTTP_PROXY, HTTPS_PROXY, ALL_PROXY, either case) is not covered. So while
 * the home calls the model door (`door`) and the .env sets a proxy, both lines hold
 * the hosts the .env names with loopback added last (adapter-launch.js
 * withLoopbackNoProxy); a line written so earlier (quoted, loopback last) loses that
 * loopback again once either is gone, and goes when nothing else is left. Any other
 * line stays as the owner wrote it. The same .env compiles to the same lines.
 */
export function noProxyEnv(existing, door) {
  const found = {};
  const ours = new Set();
  let proxied = false;
  for (const line of (existing || "").split(/\r?\n/)) {
    const [, name, raw] = line.match(envEntry) || [];
    if (!name) continue;
    const value = raw.replace(/^(['"])(.*)\1$/, "$2");
    if (proxyNames.has(name.toUpperCase()) && value) proxied = true;
    if (!noProxyNames.includes(name)) continue;
    found[name] = value;
    if (raw.startsWith("'") && raw.endsWith(`${loopback}'`)) ours.add(name);
    else ours.delete(name);
  }
  if (door && proxied) {
    const env = {
      NO_PROXY: hostsOf(found.NO_PROXY).join(","),
      no_proxy: hostsOf(found.no_proxy).join(","),
    };
    withLoopbackNoProxy(env);
    return {
      owned: noProxyNames,
      values: { NO_PROXY: env.NO_PROXY, no_proxy: env.no_proxy },
    };
  }
  const owned = noProxyNames.filter((name) => ours.has(name));
  const values = {};
  for (const name of owned) {
    const hosts = hostsOf(found[name]).join(",");
    if (hosts) values[name] = hosts;
  }
  return { owned, values };
}

/**
 * Whether Hermes can reach a connection's provider (assistant-models.js) over Chat
 * Completions: every endpoint agents may use offers it at the same base URL, also one
 * an agent's own model reaches on Responses (onResponses).
 */
export const speaksChatCompletions = (provider) =>
  provider?.api === "openai-completions" || provider?.api === "openai-responses";

/**
 * Whether an agent's own model runs on Responses: a connection that sends a key and
 * offers Responses (assistant-provider-endpoint.js nativeApi, the rule OpenClaw agents
 * follow). Azure reasoning deployments refuse function tools on Chat Completions
 * unless `reasoning_effort` is "none" (AGENTPIER-439).
 */
export const onResponses = (provider) =>
  provider?.api === "openai-responses" && !!provider.apiKey;

// The named provider of an agent's own model on Responses. Hermes honours
// `api_mode: codex_responses` for a non-OpenAI host only on a named `providers:`
// entry: a plain `provider: custom` drops it there (hermes_cli/runtime_provider.py
// `_resolve_plain_custom_api_mode`; runtime_provider_custom.py
// `_resolve_named_custom_runtime` keeps it). The mixture's aggregator uses the same
// name (mixture.js), on Chat Completions, while advisors are set.
export const responsesProvider = "agentpier-model";
const reference = (name) => `\${${name}}`;

// Request headers for an endpoint that takes its key in another header than
// `Authorization: Bearer` (assistant-provider-endpoint.js `authHeader`). An empty
// Authorization replaces the SDK's Bearer credential, as OpenClaw's compile does.
function keyHeaders(provider) {
  const header = provider.authHeader === false && provider.headers;
  if (!header) return undefined;
  const name = Object.keys(header).find((key) => key !== "authorization");
  if (!name) return { Authorization: reference(endpointKeyEnv) };
  return { Authorization: "", [name]: reference(endpointKeyEnv) };
}

/**
 * Hermes's `model` section and .env secrets for `connection`, or
 * `{ unsupported }` naming why Hermes cannot use it: "modelAccount" for a ChatGPT
 * account, "modelProtocol" for a transport other than Chat Completions. `providers`:
 * the named providers the section needs. Pure.
 *
 * A keyed connection that offers Responses (onResponses) runs on Responses, as on
 * OpenClaw: `provider: custom:agentpier-model` with the named entry's `base_url`,
 * `api_mode: codex_responses`, key name and key header. Hermes's Responses transport
 * knows Azure hosts (agent/transports/codex.py `_is_azure_responses`).
 *
 * Every other endpoint kind AgentPier offers agents (OpenAI, Azure OpenAI,
 * Anthropic's and other vendors' OpenAI-compatible APIs, Ollama, llama.cpp, LM
 * Studio, …) offers Chat Completions (assistant-provider-endpoint.js) and is compiled
 * as `provider: custom` with `api_mode: chat_completions`; the explicit mode keeps
 * Hermes from switching an api.openai.com or `/anthropic` URL to another wire
 * protocol (agent/agent_init.py `_resolve_api_mode`, `_finalize_routing`). The
 * endpoint's Chat Completions options need no key in Hermes v1.1.2:
 * - maxTokensField: Hermes sends no output cap on an agent's turns (the gateway's
 *   runtime carries no `max_tokens`, agent/transports/chat_completions.py
 *   `_apply_max_tokens`); where it sends one it picks `max_completion_tokens` for
 *   api.openai.com, Azure OpenAI and the GPT-4o/4.1/5 and o-series models itself
 *   (run_agent.py `_max_tokens_param`).
 * - streamUsage: Hermes asks for usage in the stream (`stream_options`) and repeats
 *   the request without it for the rest of the session once an endpoint refuses it
 *   (agent/chat_completion_helpers.py `_rejects_stream_options`).
 *
 * A ChatGPT account (`connection.chatgpt`, model-accounts.js) runs on Hermes's own
 * `openai-codex` provider, which keeps the Codex request shaping on (agent/
 * codex_responses_adapter.py `is_codex_backend` is true for that provider whatever
 * its URL; a plain `provider: custom` drops `api_mode: codex_responses` for a host
 * other than OpenAI's, runtime_provider.py `_resolve_plain_custom_api_mode`). Its
 * requests go to AgentPier's model proxy (`modelProxy.url`, HERMES_CODEX_BASE_URL),
 * which holds the account's tokens, and carry only the proxy's credential for this
 * agent, as an `api_key` row of Hermes's credential pool in auth.json (`auth`,
 * home-merge.js mergeAuth): Hermes refreshes only `oauth` rows that have a refresh
 * token (agent/credential_pool/entries.py), so it never redeems anything; OpenAI's refresh
 * token stays with AgentPier, the only refresher. A login OpenClaw still holds
 * (`holder: "openclaw"`) has no such proxy access until the owner moves it to
 * AgentPier: "modelAccount".
 */
export function modelSection(connection, { modelProxy } = {}) {
  const section = baseSection(connection, modelProxy);
  // Hermes hands a tool's page images (pdf.js) to a model it knows sees them: a
  // custom endpoint's model is unknown to its catalog unless config.yaml says so
  // (agent/image_routing.py `_supports_vision_override`).
  if (section.images) section.section.supports_vision = true;
  return section;
}

function baseSection(connection, modelProxy) {
  if (connection?.chatgpt) return chatgptSection(connection.chatgpt, modelProxy);
  const provider = connection?.provider;
  if (!provider) return { unsupported: "modelAccount" };
  if (!speaksChatCompletions(provider)) return { unsupported: "modelProtocol" };
  const [model] = provider.models || [];
  if (!model?.id) return { unsupported: "modelProtocol" };
  if (isOpenRouter(connection.kind, provider))
    return {
      section: {
        provider: "openrouter",
        default: model.id,
        // The model door in vault mode (Hermes's openrouter provider takes
        // `model.base_url`); OpenRouter's own URL needs none.
        ...(provider.baseUrl !== openRouterUrl && { base_url: provider.baseUrl }),
        api_mode: "chat_completions",
      },
      env: provider.apiKey ? { [openRouterKeyEnv]: provider.apiKey } : {},
      // AgentPier's OpenRouter catalog lists the model's image input
      // (assistant-models.js); Hermes's own lookup may not know the model.
      images: Array.isArray(model.input) && model.input.includes("image"),
    };
  const headers = provider.apiKey ? keyHeaders(provider) : undefined;
  const context = Number.isInteger(model.contextWindow) && {
    context_length: model.contextWindow,
  };
  // Hermes sends images natively only to models it knows see them.
  const images = Array.isArray(model.input) && model.input.includes("image");
  if (onResponses(provider))
    return {
      section: { provider: `custom:${responsesProvider}`, default: model.id, ...context },
      providers: {
        [responsesProvider]: {
          base_url: provider.baseUrl,
          api_mode: "codex_responses",
          key_env: endpointKeyEnv,
          ...(headers && { extra_headers: headers }),
        },
      },
      env: { [endpointKeyEnv]: provider.apiKey },
      images,
    };
  return {
    section: {
      provider: "custom",
      default: model.id,
      base_url: provider.baseUrl,
      api_mode: "chat_completions",
      ...(provider.apiKey && { key_env: endpointKeyEnv }),
      ...(headers && { extra_headers: headers }),
      ...context,
    },
    env: provider.apiKey ? { [endpointKeyEnv]: provider.apiKey } : {},
    images,
  };
}

/** The openai-codex pool row of a proxy credential (home-merge.js mergeAuth). */
export const codexPoolRow = (baseUrl, credential) => ({
  id: "agentpier",
  label: "AgentPier",
  auth_type: "api_key",
  priority: 0,
  source: agentPierPoolSource,
  access_token: credential,
  base_url: baseUrl,
});

function chatgptSection({ profileId, modelId, holder }, modelProxy) {
  const credential = modelProxy?.credentialFor?.(profileId);
  if (holder !== "agentpier" || !modelProxy?.url || !credential)
    return { unsupported: "modelAccount" };
  const baseUrl = `${modelProxy.url}/chatgpt/codex`;
  return {
    section: { provider: "openai-codex", default: modelId },
    env: { [codexBaseEnv]: baseUrl },
    auth: codexPoolRow(baseUrl, credential),
    // OpenAI's ChatGPT models see images.
    images: true,
  };
}
