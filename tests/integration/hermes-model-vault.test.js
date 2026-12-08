// A Hermes agent in vault mode: its apply (AssistantConfig applyOwnProcess over the
// Hermes wiring's inputs) resolves every lease (model, Mixture of Agents advisors, PDF
// fallback, Perplexity search) for the agent's own model door holder
// `model:agent:<id>`, grants that holder exactly what it compiled, and a delete revokes
// it. Real ProviderConnections, AccessTokens, ModelAccess, AssistantModels,
// AssistantStore, WebSearchSettings and AssistantConfig in a temporary directory; the
// broker, the key vault and the agent's process set are stand-ins, the keys are fakes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { AssistantModels } from "../../server/features/assistants/assistant-models.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { AssistantConfig } from "../../server/features/assistants/assistant-config.js";
import { WebSearchSettings } from "../../server/features/assistants/web-search-settings.js";
import { purgeAgent } from "../../server/features/assistants/agent-deletion.js";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import {
  ModelAccess,
  OPENCLAW_HOLDER,
  agentHolder,
} from "../../server/features/providers/model-access.js";
import { parseCredentialName } from "../../server/features/providers/model-key-slots.js";
import { writePrivate } from "../../server/lib/storage.js";
import { attachHermesFleet } from "../../server/features/assistants/runtimes/hermes/hermes-hosts.js";
import { hermesApplyWiring } from "../../server/features/assistants/runtimes/hermes/wiring.js";
import { compileHome } from "../../server/features/assistants/runtimes/hermes/hermes-config/home.js";
import { readHermesConfig } from "../../server/features/assistants/runtimes/hermes/hermes-config/home-merge.js";
import { checkModel } from "../../server/features/assistants/agent-creation.js";
import { modelCheck } from "../../server/features/assistants/option-connections.js";
import { validateMemberModel } from "../../server/features/assistants/member-models.js";
import { modelName } from "../../server/features/assistants/model-switch.js";

const PORT = 41236;
const REF = "11111111-2222-4333-8444-555555555555";
const KEYS = {
  main: "main-fixture-key",
  advisor: "advisor-fixture-key",
  reader: "reader-fixture-key",
  search: "search-fixture-key",
  azure: "azure-fixture-key",
};

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-model-vault-"));
  const store = new AssistantStore({ dataDir });
  const connections = new ProviderConnections({ dataDir });
  const webSearch = new WebSearchSettings({ dataDir, connections });
  t.after(() => {
    store.close();
    webSearch.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const router = (name) =>
    connections.create({ name, providerId: "openrouter", apiKey: KEYS[name] });
  const c = {
    main: router("main"),
    advisor: router("advisor"),
    reader: router("reader"),
    search: router("search"),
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
  // The key move's marker in place of each key (model-key-vault.js).
  for (const [name, slot] of [
    ["main", "main"],
    ["advisor", "main"],
    ["reader", "main"],
    ["search", "main"],
    ["azure", "openai"],
  ])
    writePrivate(path.join(connections.directory, `${c[name].id}.json`), {
      vaultRefs: { [slot]: REF },
    });
  const tokens = new AccessTokens({
    file: path.join(dataDir, "access-tokens.json"),
    log: { warn() {} },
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
    refs: (name) => connections.secret(parseCredentialName(name)?.id)?.vaultRefs ?? null,
    target: () => null,
  };
  const modelAccess = new ModelAccess({
    broker,
    keys,
    accessTokens: tokens,
    forwarderSocket: path.join(dataDir, "forwarder.sock"),
    log: { warn() {} },
  });
  connections.modelAccess = modelAccess;
  const models = new AssistantModels({ connections });
  // The agent's process set: each apply's input is kept, a remove is noted.
  const applies = [];
  const removed = [];
  const runtime = {};
  attachHermesFleet(runtime, {
    runtimeOf: () => ({
      host: { stop: async () => {} },
      config: { apply: async (input) => applies.push(input) },
    }),
    remove: async (agent) => removed.push(agent.id),
  });
  const workspaces = path.join(dataDir, "workspaces");
  const config = new AssistantConfig({ runtime, models, store, workspaces });
  let pdf = { ready: false };
  config.hostInputs = hermesApplyWiring({
    bridge: { start: async () => null, assistants: { models } },
    webTools: { webSearch, pdf: () => pdf },
    proxy: null,
  }).hermesInputs;
  const create = (extra = {}) =>
    store.createAssistant({
      name: "Hermes",
      instructions: "",
      runtime: "hermes",
      model: { connectionId: c.main.id, modelId: "vendor/main" },
      capabilities: { memory: false, reminders: false, readPdfs: true, webSearch: true },
      ...extra,
    });
  const grants = (holder) => tokens.resolve(tokens.token(holder))?.grants ?? null;
  // The home the last apply's input compiles to over `existing`, as the agent's
  // process set writes it (hermes-runtime.js writeHome).
  const compileLast = (existing = {}) => {
    const input = applies.at(-1);
    return compileHome(input.desired, {
      workspace: path.join(workspaces, input.desired.runtimeAgentId),
      connection: { url: "http://127.0.0.1:9", token: "bridge-fixture-token" },
      pdfFallback: input.pdfFallback,
      web: input.web && { ...input.web, ddgs: false },
      existing,
    });
  };
  return {
    dataDir,
    models,
    store,
    c,
    config,
    modelAccess,
    runtime,
    tokens,
    webSearch,
    applies,
    removed,
    create,
    grants,
    compileLast,
    setPdf: (value) => {
      pdf = value;
    },
  };
}

const doorAt = (connection, slot, basePath) =>
  `http://127.0.0.1:${PORT}/model/c-${connection.id}/${slot}${basePath}`;

// An agent with an advisor, the owner's PDF fallback and Perplexity search.
function fullScene(f) {
  f.setPdf({ ready: true, connectionId: f.c.reader.id, modelId: "vendor/pdf" });
  f.webSearch.save({ revision: 0, provider: "perplexity", connectionId: f.c.search.id });
  return f.create({
    runtimeOptions: {
      hermes: {
        mixture: { advisors: [{ connectionId: f.c.advisor.id, modelId: "vendor/adv" }] },
      },
    },
  });
}

test("a Hermes apply resolves every lease for the agent's holder and grants exactly those", async (t) => {
  const f = fixture(t);
  const agent = fullScene(f);
  // An earlier apply's connection the agent no longer uses.
  f.modelAccess.allow(agentHolder(agent.id), `c-${f.c.azure.id}`);
  await f.config.applyOnce(agent.id);
  const holder = agentHolder(agent.id);
  const token = f.tokens.token(holder);
  assert.equal(typeof token, "string");
  assert.deepEqual(
    f.grants(holder).models,
    [f.c.main, f.c.advisor, f.c.reader, f.c.search].map((c) => `c-${c.id}`).sort(),
  );
  // Nothing of it went to the shared OpenClaw holder.
  assert.equal(f.grants(OPENCLAW_HOLDER), null);
  const home = f.compileLast();
  const config = readHermesConfig(home.files["config.yaml"]);
  assert.equal(
    config.providers["agentpier-model"].base_url,
    doorAt(f.c.main, "main", "/api/v1"),
  );
  assert.equal(
    config.providers["agentpier-advisor-1"].base_url,
    doorAt(f.c.advisor, "main", "/api/v1"),
  );
  const tools = JSON.parse(home.files["plugins/agentpier-team/tools.json"]);
  assert.equal(tools.pdf.fallback.url, doorAt(f.c.reader, "main", "/api/v1"));
  // Every secret in .env is the agent's token, no key.
  const env = home.files[".env"];
  for (const key of Object.values(KEYS)) assert.equal(env.includes(key), false);
  assert.match(env, new RegExp(`^OPENROUTER_API_KEY='${token}'$`, "m"));
  // No proxy in the .env: the process keeps loopback outside the host's proxy.
  assert.doesNotMatch(env, /^NO_PROXY=/m);
});

test("two Hermes compiles write a byte-identical .env", async (t) => {
  const f = fixture(t);
  const agent = fullScene(f);
  await f.config.applyOnce(agent.id);
  // An .env that sets a proxy of its own: NO_PROXY keeps the door outside it.
  const first = f.compileLast({
    ".env": "HTTPS_PROXY='http://proxy.example.test:3128'\n",
  });
  assert.match(first.files[".env"], /^NO_PROXY='127\.0\.0\.1,localhost'$/m);
  // A second apply (a settings change elsewhere) and its compile over the home.
  f.config.reset();
  await f.config.applyOnce(agent.id);
  assert.equal(f.applies.length, 2);
  const second = f.compileLast({
    "config.yaml": first.files["config.yaml"],
    ".env": first.files[".env"],
  });
  assert.equal(second.files[".env"], first.files[".env"]);
  assert.equal(second.files["config.yaml"], first.files["config.yaml"]);
  assert.equal(
    second.files["plugins/agentpier-web/__init__.py"],
    first.files["plugins/agentpier-web/__init__.py"],
  );
});

test("Hermes Perplexity search uses the door and the agent's token, not the stored copy", async (t) => {
  const f = fixture(t);
  const agent = fullScene(f);
  // Even a stored copy of the key is never read for an agent in vault mode.
  f.webSearch.keyFor = () => "stored-copy-fixture-key";
  await f.config.applyOnce(agent.id);
  const input = f.applies.at(-1);
  const token = f.tokens.token(agentHolder(agent.id));
  assert.deepEqual(input.web.search, {
    provider: "perplexity",
    key: token,
    requiresPlugin: true,
  });
  const searchUrl = `${doorAt(f.c.search, "main", "/api/v1")}/chat/completions`;
  assert.equal(input.web.searchUrl, searchUrl);
  const home = f.compileLast();
  const plugin = home.files["plugins/agentpier-web/__init__.py"];
  assert.ok(plugin.split("\n").includes(`_URL = "${searchUrl}"`));
  assert.match(
    home.files[".env"],
    new RegExp(`^AUXILIARY_AGENTPIER_WEB_SEARCH_API_KEY='${token}'$`, "m"),
  );
  assert.equal(home.files[".env"].includes("stored-copy-fixture-key"), false);
  assert.ok(f.grants(agentHolder(agent.id)).models.includes(`c-${f.c.search.id}`));
});

test("a deleted Hermes agent loses its holder", async (t) => {
  const f = fixture(t);
  const agent = fullScene(f);
  const other = f.create({ name: "Other" });
  await f.config.applyOnce(agent.id);
  await f.config.applyOnce(other.id);
  assert.notEqual(f.tokens.token(agentHolder(agent.id)), null);
  await purgeAgent(
    {
      assistants: { runtime: f.runtime, store: f.store },
      modelAccess: f.modelAccess,
    },
    agent,
  );
  assert.deepEqual(f.removed, [agent.id]);
  assert.equal(f.tokens.token(agentHolder(agent.id)), null);
  // Another agent's holder stays.
  assert.notEqual(f.tokens.token(agentHolder(other.id)), null);
});

test("a Hermes agent without PDF reading and web search is granted only its model's connection", async (t) => {
  const f = fixture(t);
  f.setPdf({ ready: true, connectionId: f.c.reader.id, modelId: "vendor/pdf" });
  f.webSearch.save({ revision: 0, provider: "perplexity", connectionId: f.c.search.id });
  const agent = f.create({
    capabilities: { memory: false, reminders: false, readPdfs: false, webSearch: false },
  });
  await f.config.applyOnce(agent.id);
  assert.deepEqual(f.grants(agentHolder(agent.id)).models, [`c-${f.c.main.id}`]);
  const input = f.applies.at(-1);
  assert.equal(input.pdfFallback, null);
  assert.equal(input.web.searchUrl, undefined);
});

test("validating a model for a Hermes agent leaves model:openclaw's grants unchanged", async (t) => {
  const f = fixture(t);
  const agent = f.create();
  await f.config.applyOnce(agent.id);
  const own = f.grants(agentHolder(agent.id));
  const model = { connectionId: f.c.advisor.id, modelId: "vendor/adv" };
  // Choosing, changing and naming a model, creating an agent, a lead's member model.
  await checkModel(f.models, agent, model);
  await checkModel(f.models, { runtime: "hermes" }, model);
  await validateMemberModel(f.models, model, modelCheck(agent));
  const service = { models: f.models, store: f.store };
  assert.equal(await modelName(service, model, agent.id), "vendor/adv");
  assert.equal(f.grants(OPENCLAW_HOLDER), null);
  // Nor is the agent granted it: its apply sets its grants.
  assert.deepEqual(f.grants(agentHolder(agent.id)), own);
  // An OpenClaw agent's check adds to the shared holder, as before.
  await checkModel(f.models, { runtime: "openclaw" }, model);
  assert.deepEqual(f.grants(OPENCLAW_HOLDER).models, [`c-${f.c.advisor.id}`]);
});

test("a Hermes agent never receives the owner's Perplexity copy of a vault key", async (t) => {
  const f = fixture(t);
  const copy = "sk-or-owner-copy-fixture";
  f.webSearch.save({
    revision: 0,
    provider: "perplexity",
    connectionId: f.c.search.id,
    perplexityKey: copy,
  });
  // Without web search: unavailable, the copy stays out of its input and .env.
  const quiet = f.create({
    capabilities: { memory: false, reminders: false, readPdfs: false, webSearch: false },
  });
  await f.config.applyOnce(quiet.id);
  assert.equal(JSON.stringify(f.applies.at(-1)).includes(copy), false);
  assert.equal(f.compileLast().files[".env"].includes(copy), false);
  // Without the model door (no broker wired): unavailable, never the copy. Its model
  // runs on a connection whose key is a file.
  const connections = f.models.connections;
  const plain = connections.create({
    name: "plain",
    providerId: "openrouter",
    apiKey: "plain-fixture-key",
  });
  connections.modelAccess = null;
  const searching = f.create({
    model: { connectionId: plain.id, modelId: "vendor/main" },
  });
  await f.config.applyOnce(searching.id);
  const input = f.applies.at(-1);
  assert.deepEqual(input.web.search, {
    provider: "perplexity",
    requiresPlugin: true,
    unavailable: true,
  });
  assert.equal(JSON.stringify(input).includes(copy), false);
  assert.equal(f.compileLast().files[".env"].includes(copy), false);
});
