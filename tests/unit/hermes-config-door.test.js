import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { desiredAgent } from "../../server/features/assistants/agent-desired-state.js";
import { assistantEndpointProvider } from "../../server/features/assistants/assistant-provider-endpoint.js";
import { compileHome } from "../../server/features/assistants/runtimes/hermes/hermes-config/home.js";
import { readHermesConfig } from "../../server/features/assistants/runtimes/hermes/hermes-config/home-merge.js";
import {
  endpointKeyEnv,
  hostedBehindLoopback,
  openRouterKeyEnv,
} from "../../server/features/assistants/runtimes/hermes/hermes-config/model.js";
import { advisorKeyEnv } from "../../server/features/assistants/runtimes/hermes/hermes-config/mixture.js";
import { pdfKeyEnv } from "../../server/features/assistants/runtimes/hermes/hermes-config/pdf.js";
import { perplexityKeyEnv } from "../../server/features/assistants/runtimes/hermes/hermes-config/web.js";
import { doorUrl } from "../../server/features/providers/model-key-slots.js";
import {
  compileDoorScenario,
  doorText,
  hermesDoorScenarios,
} from "../helpers/hermes-door-scenarios.js";

// A Hermes home in vault mode (task 13 of the model-keys-in-vault plan): a connection
// whose key the key vault holds is compiled with the loopback model door's URL and the
// agent's own access token (holder model:agent:<id>), never with its URL and key. File
// mode compiles byte for byte as before (tests/fixtures/hermes-door-golden/).

const PORT = 41235;
const TOKEN = "agent-door-fixture-token";
const workspace = "/data/assistants/workspaces/ap-a1";
const connection = { url: "http://127.0.0.1:9", token: "bridge-fixture-token" };
const door = (id) => ({
  token: TOKEN,
  url: (slot, basePath) => doorUrl(PORT, `c-${id}`, slot, basePath),
});
const doorAt = (id, slot, basePath) => doorUrl(PORT, `c-${id}`, slot, basePath);
// An OpenRouter connection's provider as assistant-models.js resolves it in vault mode.
const openRouterDoor = (id, modelId, input = ["text"]) => ({
  baseUrl: doorAt(id, "main", "/api/v1"),
  api: "openai-completions",
  apiKey: TOKEN,
  models: [{ id: modelId, name: modelId, input }],
});
// An Azure-style endpoint (key in an api-key header) through the door.
const azureConnection = (responses = false) => ({
  id: "c-azure",
  name: "Azure",
  providerId: "endpoint",
  hasSecret: true,
  endpoint: {
    preset: "azure",
    openaiBaseUrl: "https://azure.example.test/openai/v1",
    authHeader: "api-key",
    protocols: { messages: false, responses, chatCompletions: true },
    models: [{ modelId: "deploy", source: "manual", contextTokens: 128000 }],
  },
});
const azureDoor = (responses = false) =>
  assistantEndpointProvider(azureConnection(responses), "deploy", null, door("c-azure"));
const profile = (extra = {}) => ({
  id: "a1",
  name: "Agent a1",
  runtimeAgentId: "ap-a1",
  runtime: "hermes",
  revision: 1,
  model: { connectionId: "c-main", modelId: "main" },
  capabilities: { memory: true },
  ...extra,
});
const lease = (id, provider, kind) => ({
  ref: `ap-${id}/${provider.models[0].id}`,
  providerId: `ap-${id}`,
  provider,
  agentRuntime: undefined,
  kind,
  name: `c-${id}`,
});
const option = (connectionId, provider) => ({
  connectionId,
  modelId: provider.models[0].id,
  ref: `ap-${connectionId}/${provider.models[0].id}`,
  providerId: `ap-${connectionId}`,
  provider,
  display: { connection: connectionId, model: provider.models[0].id },
  name: `c-${connectionId}`,
});
const envOf = (home) =>
  Object.fromEntries(
    (home.files[".env"] || "")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), line.slice(at + 1).replace(/^'(.*)'$/, "$1")];
      }),
  );
const configOf = (home) => readHermesConfig(home.files["config.yaml"]);
// No proxy in the .env: the process keeps loopback outside the host's proxy itself.
const noLine = (env) => {
  assert.equal(env.NO_PROXY, undefined);
  assert.equal(env.no_proxy, undefined);
};

test("OpenRouter Hermes model: provider openrouter, door base_url, token in OPENROUTER_API_KEY", () => {
  const home = compileHome(
    desiredAgent(profile(), {
      model: lease("c-main", openRouterDoor("c-main", "vendor/main"), "openrouter"),
    }),
    { workspace },
  );
  const model = configOf(home).model;
  assert.equal(model.provider, "openrouter");
  assert.equal(model.default, "vendor/main");
  assert.equal(model.base_url, doorAt("c-main", "main", "/api/v1"));
  assert.equal(model.api_mode, "chat_completions");
  const env = envOf(home);
  assert.equal(env[openRouterKeyEnv], TOKEN);
  assert.equal(env[endpointKeyEnv], undefined);
  noLine(env);
});

test("endpoint Hermes model: door base_url, no extra_headers", () => {
  const chat = compileHome(
    desiredAgent(profile(), { model: lease("c-azure", azureDoor(), "endpoint") }),
    { workspace },
  );
  const model = configOf(chat).model;
  assert.equal(model.provider, "custom");
  assert.equal(model.base_url, doorAt("c-azure", "openai", "/openai/v1"));
  assert.equal(model.key_env, endpointKeyEnv);
  assert.equal(model.extra_headers, undefined);
  assert.equal(envOf(chat)[endpointKeyEnv], TOKEN);
  noLine(envOf(chat));
  // On Responses: the named provider calls the door with the token as a bearer too.
  const responses = compileHome(
    desiredAgent(profile(), { model: lease("c-azure", azureDoor(true), "endpoint") }),
    { workspace },
  );
  const named = configOf(responses).providers["agentpier-model"];
  assert.equal(named.base_url, doorAt("c-azure", "openai", "/openai/v1"));
  assert.equal(named.api_mode, "codex_responses");
  assert.equal(named.extra_headers, undefined);
  assert.equal(envOf(responses)[endpointKeyEnv], TOKEN);
});

test("mixture and PDF entries use the door and their own env names", () => {
  const advisors = [
    { connectionId: "c-or", modelId: "vendor/advisor" },
    { connectionId: "c-azure", modelId: "deploy" },
  ];
  const home = compileHome(
    desiredAgent(
      profile({
        capabilities: { memory: true, readPdfs: true },
        runtimeOptions: { hermes: { mixture: { advisors } } },
      }),
      {
        model: lease("c-main", openRouterDoor("c-main", "vendor/main"), "openrouter"),
        optionConnections: [
          option("c-or", openRouterDoor("c-or", "vendor/advisor")),
          option("c-azure", azureDoor()),
        ],
      },
    ),
    {
      workspace,
      connection,
      pdfFallback: {
        provider: azureDoor(),
        kind: "endpoint",
        images: true,
        id: "c-azure\ndeploy",
        name: "c-c-azure",
      },
    },
  );
  const config = configOf(home);
  assert.equal(config.model.provider, "moa");
  assert.deepEqual(config.providers["agentpier-model"], {
    base_url: doorAt("c-main", "main", "/api/v1"),
    api_mode: "chat_completions",
    key_env: openRouterKeyEnv,
  });
  assert.deepEqual(config.providers["agentpier-advisor-1"], {
    base_url: doorAt("c-or", "main", "/api/v1"),
    api_mode: "chat_completions",
    key_env: advisorKeyEnv(1),
  });
  // The door takes the token as a bearer, so a key-header endpoint can advise.
  assert.deepEqual(config.providers["agentpier-advisor-2"], {
    base_url: doorAt("c-azure", "openai", "/openai/v1"),
    api_mode: "chat_completions",
    key_env: advisorKeyEnv(2),
  });
  const tools = JSON.parse(home.files["plugins/agentpier-team/tools.json"]);
  assert.equal(tools.pdf.fallback.url, doorAt("c-azure", "openai", "/openai/v1"));
  assert.equal(tools.pdf.fallback.keyHeader, undefined);
  const env = envOf(home);
  for (const name of [openRouterKeyEnv, advisorKeyEnv(1), advisorKeyEnv(2), pdfKeyEnv])
    assert.equal(env[name], TOKEN, name);
  assert.equal(home.files[".env"].includes("fixture-key"), false);
});

test("a door home writes NO_PROXY only for a proxy its .env sets, byte-stable", () => {
  const doorAgent = desiredAgent(profile(), {
    model: lease("c-main", openRouterDoor("c-main", "vendor/main"), "openrouter"),
  });
  const fileAgent = desiredAgent(profile(), {
    model: lease(
      "c-main",
      {
        ...openRouterDoor("c-main", "vendor/main"),
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: "sk-or-file-fixture",
      },
      "openrouter",
    ),
  });
  const compile = (agent, text) =>
    compileHome(agent, { workspace, existing: { ".env": text } }).files[".env"];
  // No proxy in the .env: no line, and the owner's own NO_PROXY stays as written.
  const plain = compile(doorAgent, "OTHER='kept'\nNO_PROXY=intranet.example.test\n");
  assert.equal(envOf({ files: { ".env": plain } }).NO_PROXY, "intranet.example.test");
  assert.equal(envOf({ files: { ".env": plain } }).no_proxy, undefined);
  // A proxy in the .env: both lines, its hosts with loopback added.
  const proxied =
    "HTTPS_PROXY=http://proxy.example.test:3128\nNO_PROXY=intranet.example.test\n";
  const first = compile(doorAgent, proxied);
  assert.equal(
    envOf({ files: { ".env": first } }).NO_PROXY,
    "intranet.example.test,127.0.0.1,localhost",
  );
  assert.equal(
    envOf({ files: { ".env": first } }).no_proxy,
    "intranet.example.test,127.0.0.1,localhost",
  );
  assert.equal(compile(doorAgent, first), first);
  // A lowercase all_proxy counts as well.
  const all = compile(doorAgent, "all_proxy=socks5://proxy.example.test:1080\n");
  assert.equal(envOf({ files: { ".env": all } }).no_proxy, "127.0.0.1,localhost");
  // No door any more (file mode): the lines written lose loopback, the owner's hosts
  // stay (both spellings hold the merged list).
  const back = compile(fileAgent, first);
  assert.equal(envOf({ files: { ".env": back } }).NO_PROXY, "intranet.example.test");
  assert.equal(envOf({ files: { ".env": back } }).no_proxy, "intranet.example.test");
  assert.equal(compile(fileAgent, back), back);
  // The proxy removed from the .env: the lines it needed go.
  const unproxied = compile(doorAgent, all.replace(/^all_proxy=.*\n/m, ""));
  assert.equal(envOf({ files: { ".env": unproxied } }).NO_PROXY, undefined);
  assert.equal(envOf({ files: { ".env": unproxied } }).no_proxy, undefined);
});

test("Hermes Perplexity search uses the door and the agent's token, not the stored copy", () => {
  const searchUrl = `${doorAt("c-or", "main", "/api/v1")}/chat/completions`;
  const home = compileHome(
    desiredAgent(profile({ capabilities: { memory: true, webSearch: true } }), {
      model: lease("c-azure", azureDoor(), "endpoint"),
    }),
    {
      workspace,
      web: { search: { provider: "perplexity", key: TOKEN }, searchUrl, ddgs: false },
    },
  );
  const plugin = home.files["plugins/agentpier-web/__init__.py"];
  assert.ok(plugin.split("\n").includes(`_URL = "${searchUrl}"`));
  assert.equal(configOf(home).web.search_backend, "agentpier-perplexity");
  assert.equal(envOf(home)[perplexityKeyEnv], TOKEN);
  // A URL the plugin's Python string cannot hold as it is falls back to OpenRouter's.
  const odd = compileHome(
    desiredAgent(profile({ capabilities: { memory: true, webSearch: true } })),
    {
      workspace,
      web: { search: { provider: "perplexity", key: TOKEN }, searchUrl: 'http://x/"' },
    },
  );
  assert.ok(
    odd.files["plugins/agentpier-web/__init__.py"]
      .split("\n")
      .includes('_URL = "https://openrouter.ai/api/v1/chat/completions"'),
  );
});

const fixtures = path.resolve(import.meta.dirname, "../fixtures/hermes-door-golden");
// The file mode scenarios were captured before the model door; `telegram-door-bot` and
// `brave-door-search` pin the service door's values (a key in the key vault).
for (const name of Object.keys(hermesDoorScenarios))
  test(`Hermes output is byte-identical to its golden fixture: ${name}`, () => {
    const home = compileDoorScenario(hermesDoorScenarios[name]());
    const expected = fs.readFileSync(path.join(fixtures, `${name}.txt`), "utf8");
    assert.equal(doorText(home), expected);
    assert.equal(envOf(home).NO_PROXY, undefined);
  });

test("only a hosted API behind AgentPier's loopback address is named to Hermes as one", () => {
  const section = (provider, base_url) => hostedBehindLoopback({ provider, base_url });
  const door = doorAt("main", "model", "/v1");
  assert.equal(section("openai-codex"), "openai-codex");
  assert.equal(section("openrouter", door), "openrouter");
  // OpenRouter's own address needs no word; a custom endpoint may be a local server.
  assert.equal(section("openrouter"), null);
  assert.equal(section("custom", door), null);
  assert.equal(section("moa"), null);
  assert.equal(hostedBehindLoopback(undefined), null);
});
