// OpenClaw's providers in vault mode: a connection whose key the vault holds (a marker)
// compiles with a loopback model-door URL and the access token of the shared holder
// `model:gateway` instead of its URL and key, and a full compile grants that holder
// exactly the connections it compiled. In file mode nothing changes: openclaw.json is
// compared with a capture taken from the code before the door. Real ProviderConnections,
// AccessTokens and ModelAccess in a temporary directory; the broker and the key vault
// are stand-ins, the keys are fakes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { AssistantModels } from "../../server/features/assistants/assistant-models.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { readJSON, writePrivate } from "../../server/lib/storage.js";
import { AssistantProviderSynchronization } from "../../server/features/assistants/assistant-provider-synchronization.js";
import { WebSearchSettings } from "../../server/features/assistants/web-search-settings.js";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import {
  ModelAccess,
  GATEWAY_HOLDER,
  agentHolder,
} from "../../server/features/providers/model-access.js";
import { parseCredentialName } from "../../server/features/providers/model-key-slots.js";
import {
  restoreProviderKeys,
  withholdProviderKeys,
} from "../../server/features/assistants/runtimes/openclaw/runtime-doctor.js";

const PORT = 41234;
const REF = "11111111-2222-4333-8444-555555555555";
const KEYS = {
  router: "router-fixture-key",
  azure: "azure-fixture-key",
  spare: "spare-fixture-key",
  reader: "reader-fixture-key",
};
const AGENT_MODELS_KEY = "agent-models-fixture-key";
const STALE_KEY = "stale-provider-fixture-key";

function fixture(t, { vault = true, access = true } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-models-vault-"));
  const paths = runtimePaths(dataDir);
  const store = new AssistantStore({ dataDir });
  t.after(() => {
    store.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const connections = new ProviderConnections({ dataDir });
  const router = (name) =>
    connections.create({ name, providerId: "openrouter", apiKey: KEYS[name] });
  const c = {
    router: router("router"),
    spare: router("spare"),
    reader: router("reader"),
  };
  c.azure = connections.create({
    name: "azure",
    providerId: "endpoint",
    apiKey: KEYS.azure,
    endpoint: {
      preset: "custom",
      openaiBaseUrl: "https://models.example.test/openai/v1",
      authHeader: "api-key",
      protocols: { messages: false, responses: false, chatCompletions: true },
      models: [{ modelId: "deploy", source: "manual", contextTokens: 128000 }],
    },
  });
  // Keyless and local: no marker, so it keeps its direct URL in vault mode too.
  c.local = connections.create({
    name: "local",
    providerId: "endpoint",
    endpoint: {
      preset: "custom",
      openaiBaseUrl: "http://127.0.0.1:8080/v1",
      protocols: { messages: false, responses: false, chatCompletions: true },
      models: [{ modelId: "llama", source: "manual", contextTokens: 32768 }],
    },
  });
  const tokens = new AccessTokens({
    file: path.join(dataDir, "access-tokens.json"),
    log: { warn() {} },
  });
  if (vault) {
    // The key move's marker in place of each key (model-key-vault.js).
    for (const [name, slot] of [
      ["router", "main"],
      ["spare", "main"],
      ["reader", "main"],
      ["azure", "openai"],
    ])
      writePrivate(path.join(connections.directory, `${c[name].id}.json`), {
        vaultRefs: { [slot]: REF },
      });
    const broker = {
      port: PORT,
      issueToken: (holder, grants) => tokens.issue(holder, grants),
      token: (holder) => tokens.token(holder),
      revoke: async (holder) => tokens.revoke(holder),
      useModelDoor() {},
    };
    const keys = {
      vaultMode: true,
      refs: (name) =>
        connections.secret(parseCredentialName(name)?.id)?.vaultRefs ?? null,
      target: () => null,
    };
    connections.modelKeys = keys;
    // `access` false: vault mode whose broker did not come up, so no model access.
    if (access)
      connections.modelAccess = new ModelAccess({
        broker,
        keys,
        accessTokens: tokens,
        forwarderSocket: path.join(dataDir, "forwarder.sock"),
        log: { warn() {} },
      });
  }
  const models = new AssistantModels({ connections });
  let pdf = null;
  const create = (name, model, fallbacks) =>
    store.createAssistant({
      name,
      instructions: "",
      model,
      capabilities: { memory: false, reminders: false },
      ...(fallbacks && { runtimeOptions: { openclaw: { fallbacks } } }),
    });
  const assistants = {
    store,
    models,
    runtime: { paths, client: { ready: false } },
    config: { reset() {} },
  };
  const sync = new AssistantProviderSynchronization({
    assistants,
    connections,
    maintenance: {},
    pdfModel: () => pdf,
  });
  const agentModels = (agent) =>
    path.join(paths.state, "agents", agent.runtimeAgentId, "agent", "models.json");
  // `stale`: providers an earlier start compiled into openclaw.json.
  const prepare = async ({ stale = {} } = {}) => {
    const entries = Object.fromEntries(
      store.listAssistants().map((agent) => [agent.runtimeAgentId, {}]),
    );
    writePrivate(paths.config, {
      tools: { allow: ["pdf"] },
      agents: { defaults: {}, entries },
      models: { providers: { unrelated: { apiKey: "keep-fixture-key" }, ...stale } },
    });
    // What OpenClaw's merge mode kept from an earlier start, key included.
    for (const agent of store.listAssistants())
      writePrivate(agentModels(agent), {
        providers: { [`ap-${c.router.id}-old`]: { apiKey: AGENT_MODELS_KEY } },
      });
    await sync.prepare();
    return readJSON(paths.config);
  };
  const grants = () => tokens.resolve(tokens.token(GATEWAY_HOLDER))?.grants ?? null;
  return {
    paths,
    store,
    connections,
    c,
    models,
    tokens,
    sync,
    create,
    prepare,
    grants,
    agentModels,
    setPdf: (value) => {
      pdf = value;
    },
  };
}

// The full scene: two agents with a fallback each and the PDF model.
function scene(f) {
  const a1 = f.create("One", { connectionId: f.c.router.id, modelId: "vendor/chat" }, [
    { connectionId: f.c.spare.id, modelId: "vendor/small" },
  ]);
  const a2 = f.create("Two", { connectionId: f.c.azure.id, modelId: "deploy" }, [
    { connectionId: f.c.local.id, modelId: "llama" },
  ]);
  f.setPdf({ connectionId: f.c.reader.id, modelId: "vendor/pdf" });
  return { a1, a2 };
}

const door = (connection, slot, basePath) =>
  `http://127.0.0.1:${PORT}/model/c-${connection.id}/${slot}${basePath}`;

test("resolve gives the door URL and the openclaw token in vault mode", (t) => {
  const f = fixture(t);
  const router = f.models.resolve({
    connectionId: f.c.router.id,
    modelId: "vendor/chat",
  });
  const token = f.tokens.token(GATEWAY_HOLDER);
  assert.equal(typeof token, "string");
  assert.equal(router.name, `c-${f.c.router.id}`);
  assert.equal(router.provider.baseUrl, door(f.c.router, "main", "/api/v1"));
  assert.equal(router.provider.apiKey, token);
  assert.equal(router.provider.api, "openai-completions");
  router.release();
  const azure = f.models.resolve({ connectionId: f.c.azure.id, modelId: "deploy" });
  assert.equal(azure.name, `c-${f.c.azure.id}`);
  assert.equal(azure.provider.baseUrl, door(f.c.azure, "openai", "/openai/v1"));
  assert.equal(azure.provider.apiKey, token);
  // The door takes the token as a bearer; the vault's forwarder places the key.
  assert.equal("authHeader" in azure.provider, false);
  assert.equal("headers" in azure.provider, false);
  azure.release();
  // A keyless connection has no marker: its own URL, no name, no grant.
  const local = f.models.resolve({ connectionId: f.c.local.id, modelId: "llama" });
  assert.equal(local.name, null);
  assert.equal(local.provider.baseUrl, "http://127.0.0.1:8080/v1");
  assert.equal("apiKey" in local.provider, false);
  local.release();
  assert.deepEqual(f.grants(), {
    models: [`c-${f.c.azure.id}`, `c-${f.c.router.id}`].sort(),
  });
  // Another holder gets its own token.
  const own = f.models.resolve(
    { connectionId: f.c.router.id, modelId: "vendor/chat" },
    { holder: agentHolder("h1") },
  );
  assert.equal(own.provider.apiKey, f.tokens.token(agentHolder("h1")));
  assert.notEqual(own.provider.apiKey, token);
  own.release();
  for (const lease of [router, azure, own])
    for (const key of Object.values(KEYS))
      assert.equal(JSON.stringify(lease.provider).includes(key), false);
});

test("resolve keeps the transport id across compiles in vault mode", async (t) => {
  const f = fixture(t);
  const { a1 } = scene(f);
  const first = await f.prepare();
  const second = await f.prepare();
  assert.equal(
    first.agents.entries[a1.runtimeAgentId].model.primary,
    second.agents.entries[a1.runtimeAgentId].model.primary,
  );
  assert.deepEqual(first.models.providers, second.models.providers);
  const lease = f.models.resolve({ connectionId: f.c.router.id, modelId: "vendor/chat" });
  assert.equal(lease.modelRef, first.agents.entries[a1.runtimeAgentId].model.primary);
  lease.release();
});

test("a full compile replaces the openclaw grants", async (t) => {
  const f = fixture(t);
  const { a1, a2 } = scene(f);
  // Perplexity web search on a connection no agent model uses, its key in the vault:
  // the plugin does not go through the door, so it never grants `model:gateway`.
  const search = f.connections.create({
    name: "search",
    providerId: "openrouter",
    apiKey: "search-fixture-key",
  });
  writePrivate(path.join(f.connections.directory, `${search.id}.json`), {
    vaultRefs: { main: REF },
  });
  const webSearch = new WebSearchSettings({
    dataDir: path.dirname(f.paths.root),
    connections: f.connections,
  });
  t.after(() => webSearch.close());
  webSearch.save({ revision: 0, provider: "perplexity", connectionId: search.id });
  webSearch.resolve();
  const compiled = [f.c.router, f.c.spare, f.c.azure, f.c.reader]
    .map((c) => `c-${c.id}`)
    .sort();
  await f.prepare();
  assert.deepEqual(f.grants(), { models: compiled });
  assert.equal(f.grants().models.includes(`c-${search.id}`), false);
  // Only the router remains compiled; a check of another connection between the
  // compiles (a model switch validates through resolve) grants it until then.
  f.store.updateAssistant(a1.id, { runtimeOptions: {} }, a1.revision);
  f.store.updateAssistant(
    a2.id,
    {
      model: { connectionId: f.c.router.id, modelId: "vendor/chat" },
      runtimeOptions: {},
    },
    a2.revision,
  );
  f.setPdf(null);
  f.models
    .resolve(
      { connectionId: f.c.azure.id, modelId: "deploy" },
      { holder: GATEWAY_HOLDER },
    )
    .release();
  assert.deepEqual(f.grants(), { models: compiled });
  webSearch.resolve();
  await f.prepare();
  assert.deepEqual(f.grants(), { models: [`c-${f.c.router.id}`] });
});

test("openclaw.json carries no key after prepare in vault mode", async (t) => {
  const f = fixture(t);
  const { a1, a2 } = scene(f);
  const config = await f.prepare();
  const text = fs.readFileSync(f.paths.config, "utf8");
  for (const key of Object.values(KEYS)) assert.equal(text.includes(key), false, key);
  const token = f.tokens.token(GATEWAY_HOLDER);
  const { providers } = config.models;
  const one = config.agents.entries[a1.runtimeAgentId].model;
  const two = config.agents.entries[a2.runtimeAgentId].model;
  const of = (ref) => providers[ref.split("/")[0]];
  assert.equal(of(one.primary).baseUrl, door(f.c.router, "main", "/api/v1"));
  assert.equal(of(one.fallbacks[0]).baseUrl, door(f.c.spare, "main", "/api/v1"));
  assert.equal(of(two.primary).baseUrl, door(f.c.azure, "openai", "/openai/v1"));
  assert.equal(of(two.fallbacks[0]).baseUrl, "http://127.0.0.1:8080/v1");
  const pdf = config.agents.defaults.pdfModel.primary;
  assert.equal(of(pdf).baseUrl, door(f.c.reader, "main", "/api/v1"));
  for (const ref of [one.primary, one.fallbacks[0], two.primary, pdf])
    assert.equal(of(ref).apiKey, token);
  assert.equal(providers.unrelated.apiKey, "keep-fixture-key");
  // The scrub ran while the Gateway was stopped: no old provider, no key.
  for (const agent of [a1, a2]) {
    const saved = readJSON(f.agentModels(agent));
    assert.deepEqual(saved.providers, {});
    assert.equal(
      fs.readFileSync(f.agentModels(agent), "utf8").includes(AGENT_MODELS_KEY),
      false,
    );
  }
});

test("vault mode drops the providers of a connection no agent uses any more", async (t) => {
  for (const access of [true, false]) {
    const f = fixture(t, { access });
    const { a1 } = scene(f);
    // The connection an agent ran on before it switched: its key moved into the vault
    // at this start, its earlier provider still in openclaw.json with the key.
    const gone = f.connections.create({ name: "gone", providerId: "openrouter" });
    const stale = { [`ap-${gone.id}-old`]: { apiKey: STALE_KEY } };
    const config = await f.prepare({ stale });
    assert.equal(Object.hasOwn(config.models.providers, `ap-${gone.id}-old`), false);
    assert.equal(fs.readFileSync(f.paths.config, "utf8").includes(STALE_KEY), false);
    assert.equal(config.models.providers.unrelated.apiKey, "keep-fixture-key");
    // Without model access too, the agents' models.json lose their earlier providers.
    assert.deepEqual(readJSON(f.agentModels(a1)).providers, {}, `access ${access}`);
  }
});

test("Doctor's key withholding treats a door token like a key", async (t) => {
  const f = fixture(t);
  scene(f);
  await f.prepare();
  const before = fs.readFileSync(f.paths.config, "utf8");
  const token = f.tokens.token(GATEWAY_HOLDER);
  const withheld = withholdProviderKeys(f.paths);
  assert.equal(withheld.filter(([, value]) => value === token).length, 4);
  assert.equal(fs.readFileSync(f.paths.config, "utf8").includes(token), false);
  restoreProviderKeys(f.paths, withheld);
  assert.deepEqual(readJSON(f.paths.config), JSON.parse(before));
});

// openclaw.json as the code before the model door compiled this scene, with the
// random connection ids and transport ids replaced.
const FILE_MODE_CAPTURE = `{
  "tools": {
    "allow": [
      "pdf"
    ]
  },
  "agents": {
    "defaults": {
      "pdfModel": {
        "primary": "ap-<reader>-ID/vendor/pdf",
        "fallbacks": []
      }
    },
    "entries": {
      "<agent One>": {
        "model": {
          "primary": "ap-<router>-ID/vendor/chat",
          "fallbacks": [
            "ap-<spare>-ID/vendor/small"
          ]
        }
      },
      "<agent Two>": {
        "model": {
          "primary": "ap-<azure>-ID/deploy",
          "fallbacks": [
            "ap-<local>-ID/llama"
          ]
        }
      }
    }
  },
  "models": {
    "providers": {
      "unrelated": {
        "apiKey": "keep-fixture-key"
      },
      "ap-<router>-ID": {
        "baseUrl": "https://openrouter.ai/api/v1",
        "api": "openai-completions",
        "apiKey": "router-fixture-key",
        "models": [
          {
            "id": "vendor/chat",
            "name": "vendor/chat",
            "input": [
              "text"
            ]
          }
        ]
      },
      "ap-<spare>-ID": {
        "baseUrl": "https://openrouter.ai/api/v1",
        "api": "openai-completions",
        "apiKey": "spare-fixture-key",
        "models": [
          {
            "id": "vendor/small",
            "name": "vendor/small",
            "input": [
              "text"
            ]
          }
        ]
      },
      "ap-<azure>-ID": {
        "baseUrl": "https://models.example.test/openai/v1",
        "api": "openai-completions",
        "apiKey": "azure-fixture-key",
        "authHeader": false,
        "headers": {
          "authorization": "",
          "api-key": "azure-fixture-key"
        },
        "models": [
          {
            "id": "deploy",
            "name": "deploy",
            "contextWindow": 128000,
            "maxTokens": 32000,
            "input": [
              "text"
            ]
          }
        ]
      },
      "ap-<local>-ID": {
        "baseUrl": "http://127.0.0.1:8080/v1",
        "api": "openai-completions",
        "models": [
          {
            "id": "llama",
            "name": "llama",
            "contextWindow": 32768,
            "maxTokens": 8192,
            "input": [
              "text"
            ]
          }
        ]
      },
      "ap-<reader>-ID": {
        "baseUrl": "https://openrouter.ai/api/v1",
        "api": "openai-completions",
        "apiKey": "reader-fixture-key",
        "models": [
          {
            "id": "vendor/pdf",
            "name": "vendor/pdf",
            "input": [
              "text"
            ]
          }
        ]
      }
    }
  }
}
`;

function normalized(text, f) {
  let out = text;
  for (const agent of f.store.listAssistants())
    out = out.split(agent.runtimeAgentId).join(`<agent ${agent.name}>`);
  for (const [name, connection] of Object.entries(f.c))
    out = out.split(connection.id).join(`<${name}>`);
  return out.replace(
    /(ap-<[a-z]+>-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
    "$1ID",
  );
}

test("file mode keeps the providers of a connection no agent uses", async (t) => {
  const f = fixture(t, { vault: false });
  scene(f);
  const stale = { "ap-gone-old": { apiKey: STALE_KEY } };
  const config = await f.prepare({ stale });
  assert.deepEqual(config.models.providers["ap-gone-old"], stale["ap-gone-old"]);
});

test("file mode compiles exactly as before and does not scrub", async (t) => {
  const f = fixture(t, { vault: false });
  const { a1 } = scene(f);
  await f.prepare();
  const text = normalized(fs.readFileSync(f.paths.config, "utf8"), f);
  assert.equal(text, FILE_MODE_CAPTURE);
  assert.equal(f.tokens.token(GATEWAY_HOLDER), null);
  assert.deepEqual(readJSON(f.agentModels(a1)), {
    providers: { [`ap-${f.c.router.id}-old`]: { apiKey: AGENT_MODELS_KEY } },
  });
});
