import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import {
  ProviderConnections,
  hasKey,
} from "../../server/features/providers/provider-connections.js";
import { providerConnectionRoutes } from "../../server/http/routes/provider-connections.js";
import { ProviderCatalog } from "../../server/features/providers/provider-catalog.js";
import { ProviderAccess } from "../../server/features/providers/provider-access.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { Doctor } from "../../server/features/operations/doctor.js";
import { ProviderHistory } from "../../server/features/chat/provider-history.js";
function fixture(t) {
  const dataDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-connections-")),
  );
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const providerCatalog = new ProviderCatalog({ dataDir });
  const connections = new ProviderConnections({ dataDir, providerCatalog });
  const accounts = new AccountStore({
    dataDir,
    home: dataDir,
    providerCatalog,
    providerConnections: connections,
  });
  const access = new ProviderAccess({ accounts, connections, providerCatalog });
  return { dataDir, providerCatalog, connections, accounts, access };
}
test("central credentials are redacted, rotated and removed without provider identity changes", (t) => {
  const { dataDir, connections } = fixture(t);
  const connection = connections.create({
    name: "Shared",
    providerId: "openrouter",
    apiKey: "fixture-key",
  });
  assert.equal(connection.hasSecret, true);
  assert.deepEqual(connection.tools, ["codex", "claude", "opencode"]);
  assert.equal(JSON.stringify(connections.list()).includes("fixture-key"), false);
  assert.equal(
    fs
      .readFileSync(path.join(dataDir, "provider-connections.json"), "utf8")
      .includes("fixture-key"),
    false,
  );
  assert.equal(
    fs.statSync(
      path.join(dataDir, "provider-connection-secrets", `${connection.id}.json`),
    ).mode & 0o777,
    0o600,
  );
  connections.update(connection.id, { name: "Renamed", apiKey: "" });
  assert.equal(connections.secret(connection.id).apiKey, "fixture-key");
  connections.update(connection.id, { apiKey: "rotated-fixture" });
  assert.equal(connections.secret(connection.id).apiKey, "rotated-fixture");
  assert.throws(() => connections.update(connection.id, { providerId: "zai" }));
  assert.throws(() =>
    connections.update(connection.id, { apiKey: "new", removeApiKey: true }),
  );
  assert.throws(() =>
    connections.create({ name: "Bad", providerId: "openrouter", contextTokens: 1000000 }),
  );
  connections.update(connection.id, { removeApiKey: true });
  assert.equal(connections.get(connection.id).hasSecret, false);
  assert.equal(connections.secret(connection.id), null);
  connections.remove(connection.id);
  assert.deepEqual(connections.list(), []);
  assert.throws(() => connections.get(connection.id), { status: 404 });
});
test("untrusted connection identifiers cannot read or mutate neighboring credential files", async (t) => {
  const { dataDir, connections } = fixture(t);
  const connection = connections.create({
    name: "Canonical",
    providerId: "openrouter",
    apiKey: "selected-fixture-key",
  });
  const neighbor = path.join(dataDir, "neighbor.json");
  fs.writeFileSync(neighbor, JSON.stringify({ apiKey: "neighbor-fixture-key" }));
  const before = fs.readFileSync(neighbor, "utf8");
  const metadata = fs.readFileSync(connections.file, "utf8");
  for (const id of [
    "../neighbor",
    "..\\neighbor",
    "%2e%2e%2fneighbor",
    path.join(dataDir, "neighbor"),
    `${connection.id}/../../neighbor`,
    `${connection.id}\0`,
    "00000000-0000-0000-0000-000000000000",
    null,
    { toString: () => connection.id },
  ]) {
    assert.equal(connections.secret(id), null);
    assert.throws(() => connections.update(id, { apiKey: "replacement" }), {
      status: 404,
    });
    assert.throws(() => connections.update(id, { removeApiKey: true }), { status: 404 });
    assert.throws(() => connections.remove(id), { status: 404 });
  }
  assert.equal(fs.readFileSync(neighbor, "utf8"), before);
  assert.equal(fs.readFileSync(connections.file, "utf8"), metadata);
  assert.equal(connections.secret(connection.id).apiKey, "selected-fixture-key");
});
test("generated profiles reuse central keys and retain exact history roots after restart and deletion", async (t) => {
  const { dataDir, providerCatalog, connections, accounts, access } = fixture(t);
  const connection = connections.create({
    name: "Shared",
    providerId: "openrouter",
    apiKey: "shared-fixture",
  });
  const chosen = [];
  for (const tool of ["codex", "claude", "opencode"]) {
    const model = providerCatalog.list({ providerId: "openrouter", tool })[0].modelId;
    const body = { tool, providerConnectionId: connection.id, providerModelId: model };
    const { account, selection } = access.resolve(body);
    assert.equal(account.tool, tool);
    assert.equal(selection.providerConnectionId, connection.id);
    assert.equal(
      accounts.list().some((value) => value.id === account.id),
      false,
    );
    assert.equal(access.resolve(body).account.id, account.id);
    assert.equal(
      fs.existsSync(path.join(accounts.profile(account.id), "secret.json")),
      false,
    );
    assert.throws(() => accounts.update(account.id, { name: "Changed" }), {
      status: 409,
    });
    assert.throws(() => accounts.remove(account.id), { status: 409 });
    assert.throws(() => access.resolve({ accountId: account.id }), { status: 404 });
    const env = accounts.environment(account.id);
    const root = env.CODEX_HOME || env.CLAUDE_CONFIG_DIR || env.XDG_CONFIG_HOME;
    assert.ok(root.startsWith(accounts.profile(account.id) + path.sep));
    const history = new ProviderHistory({ accounts, home: dataDir });
    assert.deepEqual(history.environment({ tool, accountId: account.id }), env);
    await history.close();
    chosen.push({ account, root });
  }
  connections.update(connection.id, { apiKey: "rotation-fixture" });
  assert.equal(
    accounts.environment(chosen[0].account.id).OPENROUTER_API_KEY,
    "rotation-fixture",
  );
  connections.remove(connection.id);
  const restarted = new AccountStore({
    dataDir,
    home: dataDir,
    providerCatalog,
    providerConnections: new ProviderConnections({ dataDir, providerCatalog }),
  });
  for (const { account, root } of chosen) {
    const env = restarted.environment(account.id);
    assert.equal(env.CODEX_HOME || env.CLAUDE_CONFIG_DIR || env.XDG_CONFIG_HOME, root);
    assert.equal(env.OPENROUTER_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
    await assert.rejects(
      async () => restarted.command(account.id, { [account.tool]: "/bin/echo" }),
      {
        status: 409,
      },
    );
  }
  assert.equal(accounts.environment("local-codex").CODEX_HOME, undefined);
  assert.equal(fs.existsSync(path.join(dataDir, ".codex")), false);
});
test("native account ownership and central provider entitlement are validated before profile creation", async (t) => {
  const { connections, accounts, access, providerCatalog } = fixture(t);
  const native = accounts.create({ name: "Native Claude", tool: "claude" });
  assert.equal(
    access.resolve({ accountId: native.id, tool: "claude" }).account.id,
    native.id,
  );
  assert.throws(() => access.resolve({ accountId: native.id, tool: "codex" }));
  assert.throws(() => access.resolve({ accountId: native.id, providerModelId: "model" }));
  const before = accounts.accounts.length;
  assert.throws(() =>
    access.resolve({
      tool: "codex",
      providerConnectionId: "missing",
      providerModelId: "model",
      nativeModelId: "native",
    }),
  );
  assert.equal(accounts.accounts.length, before);
  const connection = connections.create({
    name: "GLM",
    providerId: "zai",
    apiKey: "fixture",
  });
  assert.equal(connection.tools.includes("codex"), false);
  const model = providerCatalog.list({ providerId: "zai", tool: "codex" })[0].modelId;
  const input = {
    tool: "codex",
    providerConnectionId: connection.id,
    providerModelId: model,
  };
  assert.throws(() => access.resolve(input));
  connections.update(connection.id, { responsesAccess: true });
  assert.equal(access.resolve(input).account.provider.responsesAccess, true);
  assert.throws(() => access.resolve({ ...input, accountId: native.id }));
  assert.throws(() => access.resolve({ ...input, tool: "shell" }));
  assert.throws(() => access.resolve(input, { login: true }));
  assert.throws(() => access.resolve({ ...input, providerModelId: "not-in-catalog" }));
  connections.update(connection.id, { removeApiKey: true });
  assert.throws(() => access.resolve(input), { status: 409 });
});

test("doctor checks central key presence without treating generated profiles as missing legacy keys", async (t) => {
  const { dataDir, connections, access, providerCatalog } = fixture(t);
  const connection = connections.create({
    name: "Doctor",
    providerId: "openrouter",
    apiKey: "fixture-key",
  });
  access.resolve({
    tool: "codex",
    providerConnectionId: connection.id,
    providerModelId: providerCatalog.list({ providerId: "openrouter", tool: "codex" })[0]
      .modelId,
  });
  const doctor = new Doctor({
    dataDir,
    command: async () => ({ code: 0, stdout: "fixture 1.0.0" }),
    ptyCheck: async () => true,
  });
  const report = await doctor.run({ scope: "host" });
  assert.equal(
    report.checks.find((check) => check.id === `provider-connection.${connection.id}`)
      .status,
    "ok",
  );
  assert.equal(
    report.checks.some((check) => check.id.startsWith("account.")),
    false,
  );
});
test("hasKey counts a plaintext key and a vault marker", () => {
  assert.equal(hasKey(null), false);
  assert.equal(hasKey({}), false);
  assert.equal(hasKey({ apiKey: "fixture-key" }), true);
  assert.equal(
    hasKey({ vaultRefs: { main: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab" } }),
    true,
  );
});
test("input validates a save without writing, and the save writes a marker or a reason", (t) => {
  const { connections } = fixture(t);
  const before = fs.readdirSync(connections.directory);
  assert.deepEqual(
    connections.input({ name: "OR", providerId: "openrouter", apiKey: " fixture-key " }),
    { key: "fixture-key", providerId: "openrouter", endpoint: undefined },
  );
  assert.throws(() => connections.input({ name: "", providerId: "openrouter" }));
  assert.deepEqual(connections.list(), []);
  assert.deepEqual(fs.readdirSync(connections.directory), before);
  const ref = "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab";
  const marked = connections.create(
    { name: "OR", providerId: "openrouter", apiKey: "fixture-key" },
    { vaultRefs: { main: ref } },
  );
  assert.deepEqual(connections.secret(marked.id), { vaultRefs: { main: ref } });
  assert.equal(marked.hasSecret, true);
  assert.equal(marked.launchable, true);
  assert.deepEqual(connections.input({ name: "x" }, marked.id), {
    key: undefined,
    providerId: "openrouter",
    endpoint: undefined,
  });
  connections.update(marked.id, { apiKey: "fixture-key-2" }, { fileReason: "host-tls" });
  assert.deepEqual(connections.secret(marked.id), {
    apiKey: "fixture-key-2",
    fileReason: "host-tls",
  });
  connections.update(marked.id, { apiKey: "fixture-key-3" });
  assert.deepEqual(connections.secret(marked.id), { apiKey: "fixture-key-3" });
  assert.throws(() => connections.input({ name: "x" }, "missing"), { status: 404 });
  const release = connections.acquire(marked.id);
  assert.throws(() => connections.input({ name: "x" }, marked.id), { status: 409 });
  release();
});
test("an origin change with a marker needs the key again; the view hook shapes records", (t) => {
  const { connections } = fixture(t);
  const endpoint = {
    preset: "custom",
    openaiBaseUrl: "https://gpu.example.test/v1",
    anthropicBaseUrl: null,
    protocols: { messages: false, responses: false, chatCompletions: true },
    authHeader: null,
    models: [
      {
        modelId: "m",
        label: "m",
        contextTokens: 32768,
        outputTokens: null,
        source: "detected",
        contextEdited: false,
      },
    ],
    lastTest: null,
  };
  const { id } = connections.create(
    { name: "E", providerId: "endpoint", endpoint, apiKey: "fixture-key" },
    { vaultRefs: { openai: "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab" } },
  );
  const moved = { ...endpoint, openaiBaseUrl: "https://other.example.test/v1" };
  assert.throws(() => connections.update(id, { endpoint: moved }), { status: 409 });
  // Adding a slot on the same origin needs the key too: the marker has no record for it.
  assert.throws(
    () =>
      connections.update(id, {
        endpoint: {
          ...endpoint,
          anthropicBaseUrl: "https://gpu.example.test",
          protocols: { ...endpoint.protocols, messages: true },
        },
      }),
    { status: 409 },
  );
  connections.update(id, { endpoint: moved, removeApiKey: true });
  assert.equal(connections.secret(id), null);
  assert.equal(connections.modelAccess, null);
  connections.view = (record) => ({ ...record, keyStorage: "file" });
  assert.equal(connections.get(id).keyStorage, "file");
});
test("the routes save through the model key vault when one is set", async (t) => {
  const { connections } = fixture(t);
  const calls = [];
  const services = { providerConnections: connections };
  const app = express();
  app.use(express.json(), providerConnectionRoutes(services));
  app.use((error, _request, response, _next) =>
    response.status(error.status || 500).json({ error: error.message }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (route, method, body) =>
    fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  // Without a model key vault, the store saves as before.
  const plain = await (
    await request("/provider-connections", "POST", {
      name: "Plain",
      providerId: "openrouter",
    })
  ).json();
  assert.equal(plain.keyStorage, undefined);
  // Set later (resolved per request).
  services.modelKeys = {
    async createConnection(body) {
      calls.push(["create", body.name]);
      return { ...connections.create(body), keyStorage: "vault" };
    },
    async updateConnection(id, body) {
      calls.push(["update", id, body]);
      return { ...connections.update(id, body), keyStorage: "vault" };
    },
    async removeConnection(id) {
      calls.push(["remove", id]);
      connections.remove(id);
    },
  };
  const created = await request("/provider-connections", "POST", {
    name: "OR",
    providerId: "openrouter",
    apiKey: "fixture-key",
  });
  assert.equal(created.status, 201);
  const saved = await created.json();
  assert.equal(saved.keyStorage, "vault");
  const patched = await request(`/provider-connections/${saved.id}`, "PATCH", {
    name: "Renamed",
    confirmRestart: true,
  });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).name, "Renamed");
  assert.equal(
    (await request(`/provider-connections/${saved.id}`, "DELETE")).status,
    204,
  );
  assert.deepEqual(calls, [
    ["create", "OR"],
    ["update", saved.id, { name: "Renamed" }],
    ["remove", saved.id],
  ]);
});

test("a plaintext key keeps the origin rule: same-origin slot changes need no key", (t) => {
  const { connections } = fixture(t);
  const endpoint = {
    preset: "custom",
    openaiBaseUrl: "https://gpu.example.test/v1",
    anthropicBaseUrl: null,
    protocols: { messages: false, responses: false, chatCompletions: true },
    authHeader: null,
    models: [
      {
        modelId: "m",
        label: "m",
        contextTokens: 32768,
        outputTokens: null,
        source: "detected",
        contextEdited: false,
      },
    ],
    lastTest: null,
  };
  const { id } = connections.create({
    name: "E",
    providerId: "endpoint",
    endpoint,
    apiKey: "fixture-key",
  });
  const both = {
    ...endpoint,
    anthropicBaseUrl: "https://gpu.example.test",
    protocols: { ...endpoint.protocols, messages: true },
  };
  connections.update(id, { endpoint: both }); // add
  connections.update(id, {
    endpoint: {
      ...both,
      openaiBaseUrl: "https://gpu.example.test",
      anthropicBaseUrl: "https://gpu.example.test/v1",
    },
  }); // swap
  connections.update(id, { endpoint }); // remove
  connections.update(id, { endpoint: { ...endpoint, authHeader: "X-Api-Key" } });
  assert.deepEqual(connections.secret(id), { apiKey: "fixture-key" });
  assert.throws(
    () =>
      connections.update(id, {
        endpoint: { ...endpoint, openaiBaseUrl: "https://other.example.test/v1" },
      }),
    { status: 409 },
  );
});
