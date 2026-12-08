// The endpoint connection test with a stored key in vault mode: its requests go
// through the real vault daemon's forwarder (unprivileged, temporary folders) to a
// loopback destination, and the vault places the key. `originFor` maps the stored
// origin to the destination. A typed key still goes out as plaintext.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { EndpointTester } from "../../server/features/providers/endpoint-tester.js";
import { ModelKeyVault } from "../../server/features/providers/model-key-vault.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const KEY = "sk-stored-fixture-key-1";
const TYPED = "sk-typed-fixture-key-2";
const endpoint = {
  preset: "custom",
  openaiBaseUrl: "https://gpu.example.test/v1",
  anthropicBaseUrl: null,
  authHeader: null,
};
const record = {
  ...endpoint,
  protocols: { messages: false, responses: true, chatCompletions: true },
  models: [],
  lastTest: null,
};

// Answers the listing and every probe with JSON.
function answer(req, res) {
  res.setHeader("Content-Type", "application/json");
  if (req.method === "GET") res.end(JSON.stringify({ data: [{ id: "qwen3" }] }));
  else res.end(JSON.stringify({ id: "x", choices: [], output: [] }));
}

async function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-etv-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destination = await startDestination(t, answer);
  const v = await startTokenVault(t, vault);
  const connections = new ProviderConnections({ dataDir: path.join(root, "data") });
  const lines = [];
  const log = { warn: (line) => lines.push(String(line)), error: () => {} };
  const keys = new ModelKeyVault({
    connections,
    tokens: v.backend,
    originFor: () => destination.origin,
    log,
  });
  const saved = await keys.createConnection({
    providerId: "endpoint",
    name: "GPU",
    endpoint: record,
    apiKey: KEY,
  });
  assert.equal(saved.keyStorage, "vault");
  destination.requests.length = 0;
  const tester = new EndpointTester({ connections });
  tester.modelKeys = keys;
  return { tester, destination, saved, v, lines, connections, keys };
}

test("a stored-key test sends through the vault and the provider sees the vault's key", async (t) => {
  const { tester, destination, saved } = await setup(t);
  const result = await tester.test({ connectionId: saved.id, endpoint });
  assert.ok(destination.requests.length > 0);
  for (const request of destination.requests)
    assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.equal(destination.requests[0].url, "/v1/models");
  assert.deepEqual(
    result.models.map((model) => model.modelId),
    ["qwen3"],
  );
  assert.equal(result.protocols.chatCompletions, "ok");
  assert.deepEqual(result.warnings, []);
  assert.ok(!JSON.stringify(result).includes(KEY));
});

test("a typed key is used as plaintext, as before", async (t) => {
  const { tester, destination, saved } = await setup(t);
  const direct = {
    ...endpoint,
    openaiBaseUrl: `${destination.origin}/v1`,
  };
  // Another origin: the stored key is not used, a typed one goes out as is.
  const unused = await tester.test({ connectionId: saved.id, endpoint: direct });
  assert.deepEqual(unused.warnings, ["storedKeyNotUsed"]);
  assert.ok(destination.requests.every((request) => !request.headers.authorization));
  destination.requests.length = 0;
  await tester.test({ connectionId: saved.id, endpoint: direct, apiKey: TYPED });
  assert.ok(destination.requests.length > 0);
  for (const request of destination.requests)
    assert.equal(request.headers.authorization, `Bearer ${TYPED}`);
});

test("a vault that does not answer fails the test without a key file fallback", async (t) => {
  const { tester, destination, saved, v, lines } = await setup(t);
  await v.stop();
  await assert.rejects(tester.test({ connectionId: saved.id, endpoint }), (error) => {
    assert.equal(error.status, 503);
    assert.equal(error.code, "SSH_VAULT_UNREACHABLE");
    // The fixed message names the vault only: no key, ref, address or file.
    assert.equal(error.message, serverMessages.ssh.vaultUnreachable);
    return true;
  });
  assert.equal(destination.requests.length, 0);
  assert.deepEqual(lines, []);
  // The next test runs again.
  assert.equal(tester.running, false);
});

test("a changed key header does not use the vault's key, as a changed origin", async (t) => {
  const { tester, destination, saved } = await setup(t);
  const result = await tester.test({
    connectionId: saved.id,
    endpoint: { ...endpoint, authHeader: "x-api-key" },
  });
  assert.deepEqual(result.warnings, ["storedKeyNotUsed"]);
  assert.equal(destination.requests.length, 0);
});

test("a marker outside vault mode asks for the key again", async (t) => {
  const { tester, destination, saved, connections } = await setup(t);
  // A vault-mode backup restored here, or the vault removed without an export.
  tester.modelKeys = new ModelKeyVault({ connections, tokens: null });
  await assert.rejects(tester.test({ connectionId: saved.id, endpoint }), {
    status: 409,
    message: serverMessages.providers.providerKeyNoLongerAvailable,
  });
  assert.equal(destination.requests.length, 0);
  assert.equal(tester.running, false);
});

test("a key the vault no longer holds asks for the key again", async (t) => {
  const { tester, destination, saved, v, keys } = await setup(t);
  for (const ref of Object.values(keys.refs(`c-${saved.id}`)))
    await v.backend.remove(ref);
  await assert.rejects(tester.test({ connectionId: saved.id, endpoint }), {
    status: 409,
    message: serverMessages.providers.providerKeyUnreadable,
  });
  assert.equal(destination.requests.length, 0);
});

test("without a vault the stored key is read from its file, as before", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-etv-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const destination = await startDestination(t, answer);
  const connections = new ProviderConnections({ dataDir: path.join(root, "data") });
  const direct = { ...record, openaiBaseUrl: `${destination.origin}/v1` };
  const saved = connections.create({
    providerId: "endpoint",
    name: "GPU",
    endpoint: direct,
    apiKey: KEY,
  });
  const tester = new EndpointTester({ connections });
  tester.modelKeys = new ModelKeyVault({ connections, tokens: null });
  await tester.test({
    connectionId: saved.id,
    endpoint: { ...endpoint, openaiBaseUrl: direct.openaiBaseUrl },
  });
  assert.ok(destination.requests.length > 0);
  for (const request of destination.requests)
    assert.equal(request.headers.authorization, `Bearer ${KEY}`);
});
