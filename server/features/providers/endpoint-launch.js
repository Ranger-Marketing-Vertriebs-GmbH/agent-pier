import path from "node:path";
import { problem, readJSON, writePrivate } from "../../lib/storage.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { tomlValue } from "../../lib/launch-serialization.js";
import { ADAPTER_URL_PLACEHOLDER } from "./adapter-launch.js";
import { adapterReasoning } from "./endpoint-routing.js";
import { codexModelCatalog, writeTomlConfig } from "./native-config.js";
import { CODEX_FILE_CREDENTIAL_STORES } from "./codex-credential-stores.js";

/** Codex reads the key from the environment variable named here, never from config. */
export function endpointCodexLaunch(
  result,
  description,
  secret,
  connectionName,
  { endpoint, toolSearch = false } = {},
) {
  const { model, auth } = description;
  const key = secret?.apiKey?.trim();
  const env = result.env;
  const adapter = description.route?.mode === "adapter";
  // Adapter routes carry the session token in the env variable and no URL in config.toml;
  // the placeholder URL exists only in argv until the launcher substitutes it.
  const provider = {
    name: connectionName || description.displayName,
    wire_api: "responses",
    requires_openai_auth: false,
    ...(adapter
      ? { env_key: auth.keyEnv }
      : {
          base_url: description.endpoints.responses,
          ...(key && !auth.header ? { env_key: auth.keyEnv } : {}),
          ...(key && auth.header
            ? { env_http_headers: { [auth.header]: auth.keyEnv } }
            : {}),
        }),
  };
  const config = {
    model: model.modelId,
    model_provider: description.providerKey,
    ...CODEX_FILE_CREDENTIAL_STORES,
    model_context_window: model.contextTokens,
    model_catalog_json: path.join(env.CODEX_HOME, "models.json"),
    model_providers: { [description.providerKey]: provider },
    ...(adapter ? { web_search: "disabled" } : {}),
  };
  writePrivate(
    config.model_catalog_json,
    codexModelCatalog(model, {
      contextTokens: model.contextTokens,
      description: "Custom endpoint model",
      reasoning: adapter && adapterReasoning(endpoint, description.route.source),
      images: model.images === true,
      toolSearch,
    }),
  );
  writeTomlConfig(path.join(env.CODEX_HOME, "config.toml"), config, {
    remove: adapter ? [] : ["web_search"],
  });
  const argv = adapter
    ? {
        ...config,
        model_providers: {
          [description.providerKey]: {
            ...provider,
            base_url: `${ADAPTER_URL_PLACEHOLDER}/v1`,
          },
        },
      }
    : config;
  for (const [name, value] of Object.entries(argv))
    result.args.push("-c", `${name}=${tomlValue(value)}`);
  result.args.push("--model", model.modelId);
  return config;
}

const PLACEHOLDER_KEY = "agentpier-endpoint";
const SDK = {
  chatCompletions: { npm: "@ai-sdk/openai-compatible", keyOption: "apiKey" },
  // The two official SDKs refuse to start without a key option (fact R4c) and send it as
  // `credentialHeader`.
  responses: {
    npm: "@ai-sdk/openai",
    keyOption: "apiKey",
    credentialHeader: "authorization",
    requiresKey: true,
  },
  // Fact R4a: authToken is sent as `Authorization: Bearer`, like Claude Code.
  messages: {
    npm: "@ai-sdk/anthropic",
    keyOption: "authToken",
    credentialHeader: "authorization",
    requiresKey: true,
  },
};

// OpenCode asks for at most this many output tokens (its OUTPUT_TOKEN_MAX).
const OPENCODE_OUTPUT_MAX = 32_000;

/**
 * Chat Completions request quirks the connection test found, as OpenCode model options.
 * @ai-sdk/openai-compatible spreads them into the body after its own fields, so a
 * deployment that refuses `max_tokens` (OpenAI and Azure reasoning models) gets
 * `max_completion_tokens` and a null `max_tokens` instead.
 */
function chatModelOptions(endpoint, model) {
  const chat = endpoint?.adapterCapabilities?.chatCompletions || {};
  if (chat.maxTokensField !== "max_completion_tokens") return {};
  return {
    options: {
      max_completion_tokens: Math.min(
        model.outputTokens || OPENCODE_OUTPUT_MAX,
        OPENCODE_OUTPUT_MAX,
      ),
      max_tokens: null,
    },
  };
}

/** OpenCode resolves `{env:…}` references itself, so the key stays in the environment. */
export function endpointOpenCodeLaunch(
  result,
  description,
  secret,
  connectionName,
  { endpoint } = {},
) {
  const { model, auth } = description;
  const key = secret?.apiKey?.trim();
  const cliModelId = `${description.providerKey}/${model.modelId}`;
  const reference = `{env:${auth.keyEnv}}`;
  const source = description.route?.source ?? "chatCompletions";
  const sdk = SDK[source];
  const header = auth.header?.toLowerCase();
  // An SDK that requires a key gets a fixed non-secret placeholder when none is sent as
  // such. With a custom header the SDK credential header is blanked, so only the custom
  // header carries the key.
  const keyOptions = key
    ? auth.header
      ? {
          ...(sdk.requiresKey ? { [sdk.keyOption]: PLACEHOLDER_KEY } : {}),
          headers: {
            [auth.header]: reference,
            ...(sdk.requiresKey && header !== sdk.credentialHeader
              ? { [sdk.credentialHeader]: "" }
              : {}),
          },
        }
      : { [sdk.keyOption]: reference }
    : sdk.requiresKey
      ? { [sdk.keyOption]: PLACEHOLDER_KEY }
      : {};
  // @ai-sdk/anthropic appends /messages itself, so its base ends with /v1 (fact R4b).
  const baseURL =
    source === "messages"
      ? `${description.endpoints.messages}/v1`
      : description.endpoints.responses;
  const config = {
    $schema: "https://opencode.ai/config.json",
    model: cliModelId,
    provider: {
      [description.providerKey]: {
        npm: sdk.npm,
        name: connectionName || description.displayName,
        options: {
          baseURL,
          // The key option becomes `Authorization: Bearer`; with a custom header the key is sent
          // only there, matching the connection test and Codex.
          ...keyOptions,
        },
        models: {
          [model.modelId]: {
            name: model.label,
            limit: { context: model.contextTokens, output: model.outputTokens },
            ...(source === "chatCompletions" ? chatModelOptions(endpoint, model) : {}),
          },
        },
      },
    },
  };
  const file = path.join(result.env.XDG_CONFIG_HOME, "opencode/opencode.json");
  let current;
  try {
    current = readJSON(file, {});
  } catch {
    throw problem(serverMessages.providers.managedOpenCodeConfigInvalid, 409);
  }
  writePrivate(file, {
    ...current,
    ...config,
    provider: { ...current.provider, ...config.provider },
  });
  result.env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
  result.args.push("--model", cliModelId);
  return cliModelId;
}
