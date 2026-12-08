// A provider connection's key as vault records of kind "model-key", one per slot of the
// connection, against the real vault daemon (unprivileged, temporary folders) and a
// loopback destination. `originFor` maps every logical origin to the destination.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { ModelKeyVault } from "../../server/features/providers/model-key-vault.js";
import { ProviderAccess } from "../../server/features/providers/provider-access.js";
import { AssistantModels } from "../../server/features/assistants/assistant-models.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { MODEL_KEY_KIND, validRef } from "../../server/features/ssh/vault-token-wire.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const KEY = "sk-or-fixture-key-1";
const NEW_KEY = "sk-or-fixture-key-2";
// An endpoint on https with both slots on one origin.
const ep = {
  preset: "custom",
  openaiBaseUrl: "https://gpu.example.test/v1",
  anthropicBaseUrl: "https://gpu.example.test",
  protocols: { messages: true, responses: true, chatCompletions: true },
  authHeader: null,
  models: [
    {
      modelId: "qwen3",
      label: "qwen3",
      contextTokens: 32768,
      outputTokens: null,
      source: "detected",
      contextEdited: false,
    },
  ],
  lastTest: null,
};
const plainEp = {
  ...ep,
  openaiBaseUrl: "http://127.0.0.1:11434/v1",
  anthropicBaseUrl: "http://127.0.0.1:11434",
};

// A loopback port nothing listens on.
async function closedOrigin() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

async function setup(t, { target, tokens: given, handler, wrap, fetchSeam } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-mkv-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destination = target ? null : await startDestination(t, handler);
  const v = given ? null : await startTokenVault(t, vault);
  const backend = given ?? (wrap ? wrap(v.backend) : v.backend);
  const connections = new ProviderConnections({ dataDir: path.join(root, "data") });
  const lines = [];
  const log = { warn: (line) => lines.push(String(line)), error: () => {} };
  const keys = new ModelKeyVault({
    connections,
    tokens: backend,
    originFor: () => target ?? destination.origin,
    log,
    fetchSeam,
  });
  const secretPath = (id) => path.join(connections.directory, `${id}.json`);
  const readSecret = (id) => JSON.parse(fs.readFileSync(secretPath(id), "utf8"));
  const listedRefs = async () => (await backend.list()).map((r) => r.ref).sort();
  return {
    root,
    connections,
    backend,
    vault: keys,
    v,
    destination,
    lines,
    secretPath,
    readSecret,
    listedRefs,
  };
}

test("a new OpenRouter connection in vault mode stores only a marker", async (t) => {
  const { vault: keys, backend, destination, secretPath, readSecret } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  const file = readSecret(saved.id);
  assert.deepEqual(Object.keys(file), ["vaultRefs"]);
  assert.deepEqual(Object.keys(file.vaultRefs), ["main"]);
  assert.ok(validRef(file.vaultRefs.main));
  assert.equal(saved.keyStorage, "vault");
  assert.equal(saved.keyFileReason, null);
  assert.equal(saved.hasSecret, true);
  assert.equal(saved.launchable, true);
  assert.equal(fs.statSync(secretPath(saved.id)).mode & 0o777, 0o600);
  const records = await backend.list();
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, MODEL_KEY_KIND);
  assert.equal(records[0].origin, destination.origin);
  assert.deepEqual(records[0].placement, {
    in: "header",
    name: "authorization",
    prefix: "Bearer ",
  });
  // The reach check went through the record, with the key in place.
  const [reach] = destination.requests;
  assert.equal(reach.method, "GET");
  assert.equal(reach.url, "/api/v1/models");
  assert.equal(reach.headers.authorization, `Bearer ${KEY}`);
  const name = `c-${saved.id}`;
  assert.deepEqual(keys.refs(name), file.vaultRefs);
  assert.deepEqual(await keys.target(name, "main"), {
    ref: file.vaultRefs.main,
    origin: "https://openrouter.ai",
    basePaths: ["/api", "/api/v1"],
  });
  assert.equal(await keys.target(name, "openai"), null);
  const access = keys.access(name, "main");
  assert.deepEqual(Object.keys(access), ["fetchImpl"]);
  const response = await access.fetchImpl(
    "https://openrouter.ai/api/v1/chat/completions",
  );
  assert.equal(response.status, 200);
  assert.equal(destination.requests.at(-1).url, "/api/v1/chat/completions");
  assert.equal(keys.access("c-unknown", "main"), null);
});

test("an http endpoint stays a file with plain-http and no record", async (t) => {
  const { vault: keys, backend, destination, readSecret } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "endpoint",
    name: "GPU",
    endpoint: plainEp,
    apiKey: KEY,
  });
  assert.deepEqual(readSecret(saved.id), { apiKey: KEY, fileReason: "plain-http" });
  assert.deepEqual(await backend.list(), []);
  assert.equal(destination.requests.length, 0);
  assert.equal(saved.keyStorage, "file");
  assert.equal(saved.keyFileReason, "plain-http");
  assert.equal(saved.hasSecret, true);
});

test("a 7-character key stays a file with outside-limits", async (t) => {
  const { vault: keys, backend, readSecret } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: "1234567",
  });
  assert.deepEqual(readSecret(saved.id), {
    apiKey: "1234567",
    fileReason: "outside-limits",
  });
  assert.deepEqual(await backend.list(), []);
  assert.equal(saved.keyStorage, "file");
  assert.equal(saved.keyFileReason, "outside-limits");
});

test("an unreachable host keeps the key a file with host-unreachable", async (t) => {
  const target = await closedOrigin();
  const { vault: keys, backend, readSecret, lines } = await setup(t, { target });
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  assert.deepEqual(readSecret(saved.id), { apiKey: KEY, fileReason: "host-unreachable" });
  assert.deepEqual(await backend.list(), []);
  assert.equal(saved.keyStorage, "file");
  assert.equal(saved.keyFileReason, "host-unreachable");
  assert.ok(lines.length > 0);
  assert.ok(lines.every((line) => !line.includes(KEY) && !line.includes(saved.id)));
});

test("rotating a key replaces the records and removes the old ones", async (t) => {
  const { vault: keys, destination, listedRefs } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "endpoint",
    name: "GPU",
    endpoint: ep,
    apiKey: KEY,
  });
  const name = `c-${saved.id}`;
  const old = keys.refs(name);
  assert.deepEqual(Object.keys(old).sort(), ["anthropic", "openai"]);
  assert.deepEqual(await listedRefs(), Object.values(old).sort());
  // Two reach checks, one per slot, on their model-list paths.
  assert.deepEqual(destination.requests.map((r) => r.url).sort(), [
    "/v1/models",
    "/v1/models",
  ]);
  const updated = await keys.updateConnection(saved.id, { apiKey: NEW_KEY });
  const now = keys.refs(name);
  assert.equal(updated.keyStorage, "vault");
  assert.deepEqual(Object.keys(now).sort(), ["anthropic", "openai"]);
  assert.ok(Object.values(now).every((ref) => !Object.values(old).includes(ref)));
  assert.deepEqual(await listedRefs(), Object.values(now).sort());
  assert.equal(destination.requests.at(-1).headers.authorization, `Bearer ${NEW_KEY}`);
  // A rename keeps the marker and its records.
  await keys.updateConnection(saved.id, { name: "Renamed" });
  assert.deepEqual(keys.refs(name), now);
  // Removing the key removes its records.
  const removed = await keys.updateConnection(saved.id, { removeApiKey: true });
  assert.equal(removed.hasSecret, false);
  assert.equal(removed.keyStorage, null);
  assert.deepEqual(await listedRefs(), []);
});

test("an origin change without a key is refused for a marker as for a plaintext key", async (t) => {
  const { vault: keys, connections, listedRefs } = await setup(t);
  const { id } = await keys.createConnection({
    providerId: "endpoint",
    name: "GPU",
    endpoint: ep,
    apiKey: KEY,
  });
  const refs = keys.refs(`c-${id}`);
  await assert.rejects(
    keys.updateConnection(id, {
      endpoint: { ...ep, openaiBaseUrl: "https://other.example.test/v1" },
    }),
    { status: 409 },
  );
  assert.deepEqual(keys.refs(`c-${id}`), refs);
  assert.deepEqual(await listedRefs(), Object.values(refs).sort());
  // A path-only change keeps the marker.
  await keys.updateConnection(id, {
    endpoint: { ...ep, openaiBaseUrl: "https://gpu.example.test/api/v1" },
  });
  assert.deepEqual(keys.refs(`c-${id}`), refs);
  // The same for a plaintext key.
  const plain = connections.create({
    providerId: "endpoint",
    name: "Plain",
    endpoint: ep,
    apiKey: KEY,
  });
  assert.throws(
    () =>
      connections.update(plain.id, {
        endpoint: { ...ep, openaiBaseUrl: "https://other.example.test/v1" },
      }),
    { status: 409 },
  );
});

test("moveAll moves plaintext keys, up to 4 at once, and leaves plain-http", async (t) => {
  const { vault: keys, connections, readSecret, lines } = await setup(t);
  const a = connections.create({ providerId: "openrouter", name: "A", apiKey: KEY });
  const b = connections.create({
    providerId: "endpoint",
    name: "B",
    endpoint: ep,
    apiKey: NEW_KEY,
  });
  const plain = connections.create({
    providerId: "endpoint",
    name: "P",
    endpoint: plainEp,
    apiKey: KEY,
  });
  const keyless = connections.create({ providerId: "openrouter", name: "K" });
  assert.deepEqual(await keys.moveAll(), { moved: 2, left: 0 });
  assert.deepEqual(Object.keys(readSecret(a.id)), ["vaultRefs"]);
  assert.deepEqual(Object.keys(readSecret(b.id).vaultRefs).sort(), [
    "anthropic",
    "openai",
  ]);
  assert.deepEqual(readSecret(plain.id), { apiKey: KEY });
  assert.equal(connections.secret(keyless.id), null);
  assert.deepEqual(lines, []);
  // Nothing left to move.
  assert.deepEqual(await keys.moveAll(), { moved: 0, left: 0 });
});

test("moveAll runs at most 4 credentials at once", async (t) => {
  let open = 0;
  let most = 0;
  const handler = (_req, res) => {
    open += 1;
    most = Math.max(most, open);
    setTimeout(() => {
      open -= 1;
      res.end("{}");
    }, 50);
  };
  const { vault: keys, connections } = await setup(t, { handler });
  for (let index = 0; index < 6; index += 1)
    connections.create({ providerId: "openrouter", name: `C${index}`, apiKey: KEY });
  assert.deepEqual(await keys.moveAll(), { moved: 6, left: 0 });
  assert.ok(most <= 4, `${most} reach checks ran at once`);
});

test("moveAll counts keys the vault cannot reach and logs without names or keys", async (t) => {
  const target = await closedOrigin();
  const { vault: keys, connections, readSecret, lines } = await setup(t, { target });
  const a = connections.create({ providerId: "openrouter", name: "A", apiKey: KEY });
  assert.deepEqual(await keys.moveAll(), { moved: 0, left: 1 });
  assert.deepEqual(readSecret(a.id), { apiKey: KEY, fileReason: "host-unreachable" });
  assert.equal(
    lines.at(-1),
    "1 provider key stays plaintext (refused by the key vault, its host not reachable through the vault, or its file unreadable).",
  );
  assert.ok(lines.every((line) => !line.includes(KEY) && !line.includes(a.id)));
});

test("a down vault fails the save and writes nothing", async (t) => {
  const { vault: keys, connections, v, root } = await setup(t);
  await v.stop();
  await assert.rejects(
    keys.createConnection({ providerId: "openrouter", name: "x", apiKey: KEY }),
    { code: "SSH_VAULT_UNREACHABLE" },
  );
  assert.equal(connections.list().length, 0);
  assert.deepEqual(fs.readdirSync(connections.directory), []);
  assert.equal(
    fs.existsSync(path.join(root, "data", "provider-connections.json")),
    false,
  );
  // The start's move leaves every key and says why.
  const lines = [];
  const moving = new ModelKeyVault({
    connections,
    tokens: keys.tokens,
    log: { warn: (line) => lines.push(line) },
  });
  connections.create({ providerId: "openrouter", name: "y", apiKey: KEY });
  assert.deepEqual(await moving.moveAll(), { moved: 0, left: 1 });
  assert.deepEqual(lines, [
    "1 provider key stays plaintext (the key vault is not reachable).",
  ]);
});

test("takeIn writes the key back and accepts the sibling slot", async (t) => {
  const { vault: keys, readSecret, destination } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "endpoint",
    name: "GPU",
    endpoint: ep,
    apiKey: KEY,
  });
  const refs = keys.refs(`c-${saved.id}`);
  const adapter = keys.tokenStore();
  assert.equal(adapter.kind, MODEL_KEY_KIND);
  assert.equal(adapter.commit, undefined);
  assert.deepEqual(adapter.markers().sort(), Object.values(refs).sort());
  assert.deepEqual(
    adapter.markerGroups().map((group) => group.sort()),
    [Object.values(refs).sort()],
  );
  assert.deepEqual(adapter.plaintext(), []);
  const record = { origin: destination.origin };
  assert.equal(adapter.takeIn(refs.openai, KEY, record), true);
  assert.deepEqual(readSecret(saved.id), { apiKey: KEY });
  assert.equal(adapter.takeIn(refs.anthropic, KEY, record), true);
  assert.equal(adapter.takeIn(refs.anthropic, "another-key-1", record), false);
  assert.deepEqual(readSecret(saved.id), { apiKey: KEY });
  // A fresh adapter: the key is plaintext again, one entry per credential.
  assert.deepEqual(keys.tokenStore().plaintext(), [
    {
      id: `c-${saved.id}`,
      origin: "https://gpu.example.test",
      placement: { in: "header", name: "authorization", prefix: "Bearer " },
      secret: KEY,
    },
  ]);
  // A record no marker names whose key a credential holds already is taken in.
  assert.equal(
    keys.tokenStore().takeIn("00000000-0000-4000-8000-000000000000", KEY, record),
    true,
  );
  assert.equal(
    keys
      .tokenStore()
      .takeIn("00000000-0000-4000-8000-000000000000", KEY, { origin: "https://x.test" }),
    false,
  );
});

test("markers throws when a store file cannot be read", async (t) => {
  const { vault: keys, connections } = await setup(t, {
    tokens: createFileTokenBackend(),
  });
  fs.writeFileSync(path.join(connections.directory, "broken.json"), "{");
  assert.throws(() => keys.tokenStore().markers());
});

test("a ref the vault does not hold shows missing", async (t) => {
  const { vault: keys, backend, connections } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  const name = `c-${saved.id}`;
  await backend.remove(keys.refs(name).main);
  const shown = keys.view(connections.get(saved.id), "connection");
  assert.equal(shown.keyStorage, "missing");
  assert.equal(shown.keyFileReason, null);
  assert.equal(await keys.target(name, "main"), "missing");
  // The accounts hook answers null until accounts have keys of their own.
  assert.deepEqual(keys.view({ id: "x" }, "account"), {
    id: "x",
    keyStorage: null,
    keyFileReason: null,
  });
});

test("a marker naming a record of another kind or origin is refused", async (t) => {
  const { vault: keys, backend, connections, secretPath, destination } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  const name = `c-${saved.id}`;
  const bearer = { in: "header", name: "authorization", prefix: "Bearer " };
  const secret = "fixture-" + "record-value";
  // The daemon sends any record to its own origin; only the marker ties it to a slot.
  const github = await backend.put(
    { kind: "github", origin: destination.origin, placement: bearer },
    secret,
  );
  const elsewhere = await backend.put(
    { kind: "model-key", origin: "https://other.example.test", placement: bearer },
    secret,
  );
  const header = await backend.put(
    {
      kind: "model-key",
      origin: destination.origin,
      placement: { in: "header", name: "x-api-key", prefix: "" },
    },
    secret,
  );
  for (const ref of [github, elsewhere, header]) {
    fs.writeFileSync(secretPath(saved.id), JSON.stringify({ vaultRefs: { main: ref } }));
    assert.equal(await keys.target(name, "main"), "missing");
    assert.equal(keys.access(name, "main"), null);
    assert.equal(keys.view(connections.get(saved.id)).keyStorage, "missing");
  }
});

test("an empty marker counts as missing, at the door and in the view", async (t) => {
  const { vault: keys, connections, secretPath } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  const name = `c-${saved.id}`;
  fs.writeFileSync(secretPath(saved.id), JSON.stringify({ vaultRefs: {} }));
  assert.equal(await keys.target(name, "main"), "missing");
  assert.equal(keys.access(name, "main"), null);
  assert.equal(keys.view(connections.get(saved.id)).keyStorage, "missing");
});

test("the door asks a vault that has not listed its records yet", async (t) => {
  const { vault: keys, backend } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  const name = `c-${saved.id}`;
  let listed = false;
  const fresh = new ModelKeyVault({
    connections: keys.connections,
    tokens: {
      ...backend,
      mode: "vault",
      holds: (ref) => (listed ? backend.holds(ref) : null),
      record: (ref) => (listed ? backend.record(ref) : null),
      list: async () => {
        listed = true;
        return backend.list();
      },
    },
    originFor: keys.originFor,
  });
  assert.equal((await fresh.target(name, "main")).ref, keys.refs(name).main);
  // A vault that does not answer leaves the door without a usable record.
  const down = new ModelKeyVault({
    connections: keys.connections,
    tokens: {
      ...backend,
      holds: () => null,
      record: () => null,
      list: async () => {
        throw Object.assign(new Error("down"), { code: "SSH_VAULT_UNREACHABLE" });
      },
    },
    originFor: keys.originFor,
  });
  assert.equal(await down.target(name, "main"), "no-vault");
  // Lookups that arrive while the vault is being asked share that one question.
  let lists = 0;
  const slow = new ModelKeyVault({
    connections: keys.connections,
    tokens: {
      ...backend,
      holds: () => null,
      record: () => null,
      list: async () => {
        lists += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        throw Object.assign(new Error("down"), { code: "SSH_VAULT_UNREACHABLE" });
      },
    },
    originFor: keys.originFor,
  });
  const results = await Promise.all(
    Array.from({ length: 8 }, () => slow.target(name, "main")),
  );
  assert.deepEqual(results, Array(8).fill("no-vault"));
  assert.equal(lists, 1);
});

test("file mode saves exactly as before", async (t) => {
  const {
    vault: keys,
    connections,
    readSecret,
  } = await setup(t, {
    tokens: createFileTokenBackend(),
  });
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  assert.deepEqual(readSecret(saved.id), { apiKey: KEY });
  assert.equal(saved.keyStorage, null);
  assert.equal(saved.keyFileReason, null);
  const { keyStorage: _s, keyFileReason: _r, ...plain } = saved;
  assert.deepEqual(plain, connections.get(saved.id));
  await keys.updateConnection(saved.id, { apiKey: NEW_KEY });
  assert.deepEqual(readSecret(saved.id), { apiKey: NEW_KEY });
  assert.deepEqual(await keys.moveAll(), { moved: 0, left: 0 });
  assert.equal(await keys.target(`c-${saved.id}`, "main"), null);
  await keys.removeConnection(saved.id);
  assert.deepEqual(connections.list(), []);
  // Without a backend at all, the same.
  const bare = new ModelKeyVault({ connections });
  assert.equal(bare.vaultMode, false);
  assert.equal(bare.takesKeys, false);
  const again = await bare.createConnection({
    providerId: "zai",
    name: "Z",
    apiKey: KEY,
  });
  assert.deepEqual(readSecret(again.id), { apiKey: KEY });
});

test("removing a connection removes its records", async (t) => {
  const { vault: keys, connections, listedRefs } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  assert.equal((await listedRefs()).length, 1);
  await keys.removeConnection(saved.id);
  assert.deepEqual(await listedRefs(), []);
  assert.deepEqual(connections.list(), []);
});

test("a marker outside vault mode shows the key as missing", async (t) => {
  const { vault: keys, connections, readSecret } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  assert.deepEqual(Object.keys(readSecret(saved.id)), ["vaultRefs"]);
  // A vault-mode backup restored into file mode, or the vault removed without export.
  for (const tokens of [createFileTokenBackend(), null]) {
    const files = new ModelKeyVault({ connections, tokens });
    const shown = files.view(connections.get(saved.id), "connection");
    assert.equal(shown.keyStorage, "missing");
    assert.equal(shown.keyFileReason, null);
    // No key this instance can use: nothing to launch with.
    assert.equal(shown.hasSecret, false);
    assert.equal(shown.launchable, false);
  }
  // A launch names the key to enter again, not a missing key in general.
  const files = new ModelKeyVault({ connections, tokens: createFileTokenBackend() });
  connections.view = (record) => files.view(record, "connection");
  const access = new ProviderAccess({
    accounts: { get: () => ({ id: "local-claude", tool: "claude", kind: "local" }) },
    connections,
  });
  assert.throws(
    () =>
      access.resolve({
        accountId: "local-claude",
        tool: "claude",
        providerConnectionId: saved.id,
        providerModelId: "anthropic/claude-sonnet-4.6",
      }),
    { status: 409, message: serverMessages.providers.providerKeyNoLongerAvailable },
  );
  // The agents' model list does not offer it either.
  const [capability] = new AssistantModels({ connections }).listCapabilities();
  assert.equal(capability.available, false);
  assert.equal(capability.reason, "credentialsRequired");
  connections.view = null;
  // A key that is a file shows no line in file mode, as before.
  const file = new ModelKeyVault({ connections, tokens: createFileTokenBackend() });
  const plain = await file.createConnection({
    providerId: "zai",
    name: "Z",
    apiKey: KEY,
  });
  assert.equal(plain.keyStorage, null);
});

test("a corrupt secret file does not block removing the connection", async (t) => {
  for (const tokens of [undefined, createFileTokenBackend()]) {
    const { vault: keys, connections, secretPath } = await setup(t, { tokens });
    const saved = await keys.createConnection({
      providerId: "openrouter",
      name: "OR",
      apiKey: KEY,
    });
    fs.writeFileSync(secretPath(saved.id), "{not json");
    await keys.removeConnection(saved.id);
    assert.deepEqual(connections.list(), []);
    assert.equal(fs.existsSync(secretPath(saved.id)), false);
  }
});

test("the public record's view hook applies to list and get", async (t) => {
  const { vault: keys, connections } = await setup(t);
  connections.view = (record) => keys.view(record, "connection");
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  assert.equal(connections.get(saved.id).keyStorage, "vault");
  assert.equal(connections.list()[0].keyStorage, "vault");
  assert.equal(connections.modelAccess, null);
});

test("an authHeader change without a key is refused for a marker", async (t) => {
  const { vault: keys, listedRefs } = await setup(t);
  const { id } = await keys.createConnection({
    providerId: "endpoint",
    name: "GPU",
    endpoint: ep,
    apiKey: KEY,
  });
  const refs = keys.refs(`c-${id}`);
  await assert.rejects(
    keys.updateConnection(id, { endpoint: { ...ep, authHeader: "X-Api-Key" } }),
    { status: 409 },
  );
  assert.deepEqual(keys.refs(`c-${id}`), refs);
  assert.deepEqual(await listedRefs(), Object.values(refs).sort());
});

test("records the vault's list does not prove leave the key a file, with a log line", async (t) => {
  const {
    vault: keys,
    readSecret,
    lines,
    v,
  } = await setup(t, {
    wrap: (backend) => ({ ...backend, list: async () => [] }),
  });
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  assert.deepEqual(readSecret(saved.id), { apiKey: KEY });
  assert.equal(saved.keyStorage, "file");
  assert.deepEqual(await v.backend.list(), []);
  assert.deepEqual(lines, [
    "A provider key stays a file: the key vault's list did not prove its records.",
  ]);
});

test("another vault failure in the reach check leaves the key a file and logs its code", async (t) => {
  const busy = () => async () => {
    throw Object.assign(new Error("The vault could not forward the request"), {
      code: "VAULT_FORWARD_FAILED",
      reason: "busy",
    });
  };
  const { vault: keys, backend, readSecret, lines } = await setup(t, { fetchSeam: busy });
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  assert.deepEqual(readSecret(saved.id), { apiKey: KEY });
  assert.equal(saved.keyFileReason, null);
  assert.deepEqual(await backend.list(), []);
  assert.deepEqual(lines, [
    "A provider key stays a file: its reach check failed (VAULT_FORWARD_FAILED busy).",
  ]);
});

test("an error that is not the vault's fails the save and leaves no record", async (t) => {
  const broken = () => {
    throw new TypeError("a bug");
  };
  const { vault: keys, backend, connections } = await setup(t, { fetchSeam: broken });
  await assert.rejects(
    keys.createConnection({ providerId: "openrouter", name: "OR", apiKey: KEY }),
    TypeError,
  );
  assert.deepEqual(connections.list(), []);
  assert.deepEqual(await backend.list(), []);
});

// The store's save fails once, after the key file was written.
function failSaveOnce(store) {
  const save = store.save;
  store.save = () => {
    store.save = save;
    throw Object.assign(new Error("The disk is full"), { code: "ENOSPC" });
  };
}

test("a store save that fails after the marker leaves no record and no marker", async (t) => {
  const { vault: keys, connections, listedRefs, readSecret } = await setup(t);
  failSaveOnce(connections);
  await assert.rejects(
    keys.createConnection({ providerId: "openrouter", name: "OR", apiKey: KEY }),
    { code: "ENOSPC" },
  );
  assert.deepEqual(connections.list(), []);
  assert.deepEqual(fs.readdirSync(connections.directory), []);
  assert.deepEqual(await listedRefs(), []);
  // A rotation whose save fails keeps the old marker and its records.
  const saved = await keys.createConnection({
    providerId: "endpoint",
    name: "GPU",
    endpoint: ep,
    apiKey: KEY,
  });
  const before = readSecret(saved.id);
  failSaveOnce(connections);
  await assert.rejects(
    keys.updateConnection(saved.id, {
      apiKey: NEW_KEY,
      endpoint: { ...ep, openaiBaseUrl: "https://other.example.test/v1" },
    }),
    { code: "ENOSPC" },
  );
  assert.deepEqual(readSecret(saved.id), before);
  assert.deepEqual(connections.get(saved.id).endpoint.openaiBaseUrl, ep.openaiBaseUrl);
  assert.deepEqual(await listedRefs(), Object.values(before.vaultRefs).sort());
});

test("overlapping rotations whose second store write fails keep the first's marker and records", async (t) => {
  const { vault: keys, connections, listedRefs, readSecret } = await setup(t);
  const saved = await keys.createConnection({
    providerId: "openrouter",
    name: "OR",
    apiKey: KEY,
  });
  const save = connections.save.bind(connections);
  let saves = 0;
  connections.save = () => {
    saves += 1;
    if (saves === 2)
      throw Object.assign(new Error("The disk is full"), { code: "ENOSPC" });
    return save();
  };
  const results = await Promise.allSettled([
    keys.updateConnection(saved.id, { apiKey: NEW_KEY }),
    keys.updateConnection(saved.id, { apiKey: "fixture-" + "rotated-value-three" }),
  ]);
  assert.deepEqual(
    results.map((result) => result.status),
    ["fulfilled", "rejected"],
  );
  // The marker names exactly the records the vault holds: the first rotation's.
  const marker = Object.values(readSecret(saved.id).vaultRefs).sort();
  assert.equal(marker.length, 1);
  assert.deepEqual(await listedRefs(), marker);
  assert.equal(keys.view(connections.get(saved.id)).keyStorage, "vault");
});
