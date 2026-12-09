// Perplexity web search on an OpenRouter connection whose key the key vault holds.
// OpenClaw's Perplexity plugin refuses loopback URLs, so it cannot ask through the
// model door: the owner enters the key once more and the web search settings keep that
// copy for the runtime config alone. The connection's key file stays a marker. Real
// ProviderConnections and WebSearchSettings in a temporary directory; the keys are fakes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { DatabaseSync } from "node:sqlite";
import { WebSearchSettings } from "../../server/features/assistants/web-search-settings.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { providerConnectionRoutes } from "../../server/http/routes/provider-connections.js";
import { compileOpenClawConfig } from "../../server/features/assistants/runtimes/openclaw/runtime-config.js";
import { readJSON, writePrivate } from "../../server/lib/storage.js";

const REF = "11111111-2222-4333-8444-555555555555";
const COPY = "sk-or-copy-fixture-key";
const FILE_KEY = "sk-or-file-fixture-key";

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "web-search-vault-"));
  const connections = new ProviderConnections({
    dataDir: path.join(dataDir, "providers"),
  });
  const settings = new WebSearchSettings({ dataDir, connections });
  t.after(() => {
    settings.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const marker = (name) => {
    const connection = connections.create({
      name,
      providerId: "openrouter",
      apiKey: `${name}-moved-fixture-key`,
    });
    // The key move's marker in place of the key (model-key-vault.js).
    writePrivate(path.join(connections.directory, `${connection.id}.json`), {
      vaultRefs: { main: REF },
    });
    return connection;
  };
  const file = (name) =>
    connections.create({ name, providerId: "openrouter", apiKey: FILE_KEY });
  const secretFile = (connection) =>
    readJSON(path.join(connections.directory, `${connection.id}.json`));
  const copies = () => {
    const db = new DatabaseSync(path.join(dataDir, "assistants", "web-search.sqlite"));
    try {
      return db
        .prepare("SELECT connection_id, key FROM perplexity_copy")
        .all()
        .map((row) => ({ ...row }));
    } finally {
      db.close();
    }
  };
  return { dataDir, connections, settings, marker, file, secretFile, copies };
}

// The provider connection routes over the fixture, with `modelKeys` when given.
async function serve(t, f, extra = {}) {
  const app = express();
  app.use(express.json());
  app.use(
    "/api",
    providerConnectionRoutes({
      providerConnections: f.connections,
      assistantWebSearch: f.settings,
      ...extra,
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  return (id, method, body) =>
    fetch(`http://127.0.0.1:${port}/api/provider-connections/${id}`, {
      method,
      ...(body && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
}

const plugins = {
  perplexity: {
    id: "perplexity",
    directory: "/rt/app/node_modules/@openclaw/perplexity-plugin",
  },
};
const agent = {
  id: "a1",
  runtimeAgentId: "ap-a1",
  capabilities: { webSearch: true },
};
const compile = (search) =>
  compileOpenClawConfig({
    existing: { agents: { defaults: {}, entries: { "ap-a1": { id: "ap-a1" } } } },
    paths: { workspaces: "/data/workspaces", logs: "/data/logs" },
    port: 20000,
    token: "gateway-token",
    teams: {
      directory: "/private/plugin",
      connection: { url: "http://127.0.0.1:1235", token: "bridge" },
      hostMaxConcurrent: 4,
      native: { token: "hook" },
      profiles: [agent],
    },
    webTools: {
      search,
      browser: { available: false },
      searchPlugins: plugins,
    },
  });

test("Perplexity with a vault connection is not ready until the key is entered", (t) => {
  const f = fixture(t);
  const router = f.marker("router");
  f.settings.save({ revision: 0, provider: "perplexity", connectionId: router.id });
  assert.equal(f.settings.get().ready, false);
  assert.equal(f.settings.get().perplexityKeyNeeded, true);
  assert.equal(f.settings.resolve().unavailable, true);
  assert.equal(f.settings.keyFor("perplexity", router.id), undefined);
  // Without Perplexity or without a connection nothing is asked.
  f.settings.save({ revision: 1, provider: "perplexity" });
  assert.equal("perplexityKeyNeeded" in f.settings.get(), false);
  f.settings.save({ revision: 2, provider: "duckduckgo" });
  assert.equal("perplexityKeyNeeded" in f.settings.get(), false);
});

test("the entered copy compiles into openclaw.json as webSearch.apiKey without baseUrl, and the connection file stays a marker", (t) => {
  const f = fixture(t);
  const router = f.marker("router");
  const saved = f.settings.save({
    revision: 0,
    provider: "perplexity",
    connectionId: router.id,
    perplexityKey: COPY,
  });
  assert.equal(saved.ready, true);
  assert.equal("perplexityKeyNeeded" in saved, false);
  assert.equal(JSON.stringify(saved).includes(COPY), false);
  assert.equal(JSON.stringify(f.settings.get()).includes(COPY), false);
  assert.deepEqual(f.settings.resolve(), {
    provider: "perplexity",
    key: COPY,
    requiresPlugin: true,
  });
  const config = compile(f.settings.resolve());
  assert.deepEqual(config.tools.web.search, { provider: "perplexity" });
  assert.deepEqual(config.plugins.entries.perplexity, {
    config: { webSearch: { apiKey: COPY } },
  });
  assert.deepEqual(f.secretFile(router), { vaultRefs: { main: REF } });
  assert.deepEqual(f.copies(), [{ connection_id: router.id, key: COPY }]);
  // A later save of the same choice keeps the copy; a new one replaces it.
  f.settings.save({ revision: 1, provider: "perplexity", connectionId: router.id });
  assert.equal(f.settings.resolve().key, COPY);
  f.settings.setPerplexityKey(router.id, `${COPY}-2`);
  assert.equal(f.settings.resolve().key, `${COPY}-2`);
  assert.deepEqual(f.secretFile(router), { vaultRefs: { main: REF } });
});

test("preview shows the entered copy before it is saved", (t) => {
  const f = fixture(t);
  const router = f.marker("router");
  f.settings.save({ revision: 0, provider: "perplexity", connectionId: router.id });
  const input = {
    revision: 1,
    provider: "perplexity",
    connectionId: router.id,
    perplexityKey: COPY,
  };
  assert.equal(f.settings.preview(input).key, COPY);
  assert.deepEqual(f.copies(), []);
});

test("the copy is refused unless Perplexity is chosen with that vault connection", (t) => {
  const f = fixture(t);
  const router = f.marker("router");
  const other = f.marker("other");
  const plain = f.file("plain");
  const invalid = { key: "invalid" };
  assert.throws(() => f.settings.setPerplexityKey(router.id, COPY), invalid);
  f.settings.save({ revision: 0, provider: "perplexity", connectionId: router.id });
  assert.throws(() => f.settings.setPerplexityKey(other.id, COPY), invalid);
  assert.throws(() => f.settings.setPerplexityKey(router.id, "with space"), invalid);
  assert.throws(() => f.settings.setPerplexityKey(router.id, ""), invalid);
  // A model key has at least 8 characters, surrounding whitespace not counted.
  assert.throws(() => f.settings.setPerplexityKey(router.id, "sk-or-1"), invalid);
  assert.throws(() => f.settings.setPerplexityKey(router.id, " sk-or-1 \n"), invalid);
  for (const input of [
    { revision: 1, provider: "brave", perplexityKey: COPY },
    { revision: 1, provider: "perplexity", perplexityKey: COPY },
    { revision: 1, provider: "perplexity", connectionId: plain.id, perplexityKey: COPY },
    { revision: 1, provider: "perplexity", connectionId: router.id, perplexityKey: 7 },
    {
      revision: 1,
      provider: "perplexity",
      connectionId: router.id,
      perplexityKey: "short",
    },
  ])
    assert.throws(() => f.settings.save(input), invalid);
  assert.equal(f.settings.get().revision, 1);
  assert.deepEqual(f.copies(), []);
});

test("changing the provider or the connection, or removing the connection, deletes the copy", async (t) => {
  const f = fixture(t);
  const router = f.marker("router");
  const other = f.marker("other");
  const choose = (revision) =>
    f.settings.save({
      revision,
      provider: "perplexity",
      connectionId: router.id,
      perplexityKey: COPY,
    });
  choose(0);
  f.settings.save({ revision: 1, provider: "duckduckgo" });
  assert.deepEqual(f.copies(), []);
  choose(2);
  f.settings.save({ revision: 3, provider: "perplexity", connectionId: other.id });
  assert.deepEqual(f.copies(), []);
  assert.equal(f.settings.get().perplexityKeyNeeded, true);
  choose(4);
  f.settings.save({ revision: 5, provider: "perplexity" });
  assert.deepEqual(f.copies(), []);
  choose(6);
  // Removing the connection through its route forgets the copy.
  const request = await serve(t, f);
  const response = await request(router.id, "DELETE");
  assert.equal(response.status, 204);
  assert.deepEqual(f.copies(), []);
  assert.equal(f.settings.resolve().unavailable, true);
});

test("a pasted copy is stored without its surrounding whitespace", (t) => {
  const f = fixture(t);
  const router = f.marker("router");
  f.settings.save({
    revision: 0,
    provider: "perplexity",
    connectionId: router.id,
    perplexityKey: `  ${COPY}\n`,
  });
  assert.deepEqual(f.copies(), [{ connection_id: router.id, key: COPY }]);
  f.settings.setPerplexityKey(router.id, `${COPY}-2\r\n`);
  assert.equal(f.settings.resolve().key, `${COPY}-2`);
});

test("a new or removed connection key deletes the copy", async (t) => {
  const f = fixture(t);
  const router = f.marker("router");
  const choose = (revision) =>
    f.settings.save({
      revision,
      provider: "perplexity",
      connectionId: router.id,
      perplexityKey: COPY,
    });
  // The key vault keeps a marker for a new key (model-key-vault.js updateConnection).
  const modelKeys = {
    updateConnection: async (id, input) => {
      const updated = f.connections.update(id, input);
      if (!input.removeApiKey)
        writePrivate(path.join(f.connections.directory, `${id}.json`), {
          vaultRefs: { main: REF },
        });
      return updated;
    },
    removeConnection: async (id) => f.connections.remove(id),
  };
  const request = await serve(t, f, { modelKeys });
  choose(0);
  const renamed = await request(router.id, "PATCH", { name: "renamed" });
  assert.equal(renamed.status, 200);
  assert.deepEqual(f.copies(), [{ connection_id: router.id, key: COPY }]);
  const replaced = await request(router.id, "PATCH", { apiKey: "sk-or-new-fixture-key" });
  assert.equal(replaced.status, 200);
  assert.deepEqual(f.copies(), []);
  assert.deepEqual(f.secretFile(router), { vaultRefs: { main: REF } });
  assert.equal(f.settings.get().perplexityKeyNeeded, true);
  assert.equal(f.settings.get().ready, false);
  choose(1);
  const removed = await request(router.id, "PATCH", { removeApiKey: true });
  assert.equal(removed.status, 200);
  assert.deepEqual(f.copies(), []);
  assert.equal(f.settings.get().ready, false);
});

test("a connection whose key is a file again has no copy", (t) => {
  const f = fixture(t);
  const router = f.marker("router");
  const other = f.marker("other");
  const choose = (connection) =>
    f.settings.save({
      revision: f.settings.get().revision,
      provider: "perplexity",
      connectionId: connection.id,
      perplexityKey: COPY,
    });
  const takeIn = (connection) =>
    writePrivate(path.join(f.connections.directory, `${connection.id}.json`), {
      apiKey: FILE_KEY,
    });
  // A take-in while running: the next read drops the copy and uses the file key.
  choose(router);
  takeIn(router);
  assert.equal(f.settings.resolve().key, FILE_KEY);
  assert.deepEqual(f.copies(), []);
  // Moved into the vault again: no stale copy comes back.
  writePrivate(path.join(f.connections.directory, `${router.id}.json`), {
    vaultRefs: { main: REF },
  });
  assert.equal(f.settings.get().perplexityKeyNeeded, true);
  // A take-in before a start: the start drops the copy.
  choose(other);
  takeIn(other);
  const restarted = new WebSearchSettings({
    dataDir: f.dataDir,
    connections: f.connections,
  });
  t.after(() => restarted.close());
  assert.deepEqual(f.copies(), []);
});

test("file mode web search compiles exactly as before", (t) => {
  const f = fixture(t);
  const plain = f.file("plain");
  const saved = f.settings.save({
    revision: 0,
    provider: "perplexity",
    connectionId: plain.id,
  });
  assert.deepEqual(saved, {
    revision: 1,
    provider: "perplexity",
    connectionId: plain.id,
    hasBraveKey: false,
    ready: true,
    braveKeyStorage: null,
    braveKeyFileReason: null,
  });
  assert.deepEqual(f.settings.resolve(), {
    provider: "perplexity",
    key: FILE_KEY,
    requiresPlugin: true,
  });
  assert.deepEqual(compile(f.settings.resolve()).plugins.entries.perplexity, {
    config: { webSearch: { apiKey: FILE_KEY } },
  });
  assert.throws(() => f.settings.setPerplexityKey(plain.id, COPY), { key: "invalid" });
  assert.deepEqual(f.copies(), []);
  assert.deepEqual(f.secretFile(plain), { apiKey: FILE_KEY });
});
