// web/features/provider-connections/endpoint-routes.js
// Mirrors server/features/providers/endpoint-routing.js (pinned by
// tests/unit/endpoint-routes-parity.test.js) so the dialog shows routes before saving.
import { cliDefinition, codingCliIds } from "../../../server/features/clis/catalog.js";
export const ROUTE_TOOLS = codingCliIds().sort();
/** The CLIs whose deferred tool schemas an endpoint may declare (providers.md). */
export const TOOL_SEARCH_TOOLS = ROUTE_TOOLS.filter(
  (tool) => cliDefinition(tool).capabilities.endpointToolSearch,
);
/** The wire protocol each native-routed CLI speaks; SDK-routed CLIs have none. */
export const NATIVE_SOURCE = Object.fromEntries(
  ROUTE_TOOLS.filter((id) => !cliDefinition(id).capabilities.endpointSdkRouting).map(
    (id) => [id, cliDefinition(id).protocol],
  ),
);
// Per-CLI route tables, mirrored on the server and pinned by the parity test. A new CLI
// needs an entry in both, or validateRouting refuses it and it gets no endpoint route.
export const ROUTE_CHOICES = {
  claude: ["auto", "native", "adapter:responses", "adapter:chatCompletions", "off"],
  codex: ["auto", "native", "adapter:messages", "adapter:chatCompletions", "off"],
  opencode: ["auto", "messages", "responses", "chatCompletions", "off"],
};
export const DEFAULT_ROUTING = { claude: "auto", codex: "auto", opencode: "auto" };
const ADAPTER_ORDER = ["responses", "messages", "chatCompletions"];
// OpenCode prefers Responses: its Chat provider (@ai-sdk/openai-compatible) always sends
// max_tokens, which OpenAI and Azure reasoning deployments refuse.
const OPENCODE_ORDER = ["responses", "chatCompletions", "messages"];
const filled = (value) => typeof value === "string" && value.trim() !== "";

function unavailable(endpoint, source) {
  if (source === "messages" && !filled(endpoint.anthropicBaseUrl))
    return "anthropicUrlMissing";
  if (source !== "messages" && !filled(endpoint.openaiBaseUrl)) return "openaiUrlMissing";
  return endpoint.protocols?.[source] === true ? null : "protocolOff";
}
const enabled = (endpoint, source) => unavailable(endpoint, source) === null;

/** The source a choice names, or null for "auto" and "off". */
export function choiceSource(tool, choice) {
  if (choice === "auto" || choice === "off") return null;
  if (cliDefinition(tool).capabilities.endpointSdkRouting) return choice;
  return choice === "native" ? NATIVE_SOURCE[tool] : choice.slice("adapter:".length);
}

export function resolveDraftRoute(endpoint, tool) {
  const choice = endpoint?.routing?.[tool] ?? "auto";
  if (choice === "off" || !ROUTE_CHOICES[tool]) return null;
  if (cliDefinition(tool).capabilities.endpointSdkRouting) {
    const source =
      choice === "auto" ? OPENCODE_ORDER.find((s) => enabled(endpoint, s)) : choice;
    if (!source || !enabled(endpoint, source)) return null;
    return { mode: source === "chatCompletions" ? "native" : "sdk", source };
  }
  const native = NATIVE_SOURCE[tool];
  if (choice === "native" || choice === "auto") {
    if (enabled(endpoint, native)) return { mode: "native", source: native };
    if (choice === "native") return null;
    const source = ADAPTER_ORDER.find((s) => s !== native && enabled(endpoint, s));
    return source ? { mode: "adapter", source } : null;
  }
  const source = choiceSource(tool, choice);
  return enabled(endpoint, source) ? { mode: "adapter", source } : null;
}

export const routeOptions = (endpoint, tool) =>
  ROUTE_CHOICES[tool].map((choice) => {
    const source = choiceSource(tool, choice);
    const reason = source ? unavailable(endpoint, source) : null;
    return { choice, source, available: reason === null, reason };
  });

// Sources whose options apply: adapter routes, and OpenCode's own Chat Completions
// route, which takes the probed output limit field (endpoint-launch.js).
export const adapterSources = (endpoint) => {
  const used = new Set(
    ROUTE_TOOLS.map((tool) => resolveDraftRoute(endpoint, tool))
      .filter(
        (route) =>
          route?.mode === "adapter" ||
          (route?.mode === "native" && route.source === "chatCompletions"),
      )
      .map((route) => route.source),
  );
  return ["messages", "responses", "chatCompletions"].filter((s) => used.has(s));
};

const flag = (name, value) => ({ name, default: value });
export const CAPABILITY_FIELDS = {
  messages: [flag("promptCache", true), flag("thinkingBudget", false)],
  responses: [
    flag("promptCacheKey", false),
    flag("reasoningEffort", true),
    flag("parallelToolCalls", false),
  ],
  chatCompletions: [
    flag("promptCacheKey", false),
    flag("streamUsage", true),
    flag("reasoningEffort", false),
    flag("parallelToolCalls", false),
    flag("reasoningReplay", false),
    { name: "systemMessages", default: "merge", choices: ["merge", "inline"] },
    {
      name: "maxTokensField",
      default: "max_tokens",
      choices: ["max_tokens", "max_completion_tokens"],
    },
  ],
};
